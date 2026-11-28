-- Newline-JSON link to the master: dials its loopback port, or on a dedicated server listens for it to dial in.

local Json = require("common/json")
local JsonDecode = require("common/json_decode")

local Link = {}
Link.__index = Link

-- Longest line read from the master; anything longer closes the connection.
Link.MAX_LINE = 256 * 1024
-- Seconds a master that dialed in has to send its hello.
Link.HELLO_WITHIN = 5
-- Seconds between dial attempts while the master is not reachable.
Link.REDIAL_AFTER = 2
-- Seconds a dial may stay pending before it is given up and retried.
Link.CONNECT_WITHIN = 5
-- Unsent bytes allowed on an open connection; past this the master is not reading and the link is dropped.
Link.MAX_OUT = 64 * 1024
-- Lines kept while not connected; older ones are dropped first.
Link.MAX_QUEUE = 64
-- Bytes asked of the socket per read. Kyber reads up to 2048 bytes into a stack buffer and allocates
-- from the game's global arena above that, on every call.
Link.CHUNK = 2048
-- Reads per pump, so one busy tick cannot stall the server.
Link.MAX_READS = 16
-- Winsock's "would block" code; a send that hits it is retried on the next pump.
Link.WOULD_BLOCK = "10035"

-- New link in `mode` ("dial" or "listen") on `port` for one match.
local function new(mode, port, matchKey, secret)
    return setmetatable({
        mode = mode,
        port = port,
        matchKey = matchKey,
        secret = secret,
        phase = "idle",
        wait = 0,
        queue = {},
        out = "",
        inbox = "",
        sock = nil,
        server = nil,
        opens = 0,
    }, Link)
end

-- A link that dials the master's loopback port and proves itself with the match secret.
function Link.dial(port, matchKey, secret)
    return new("dial", port, matchKey, secret)
end

-- A link that listens on `port` for the master. Refused (nil) unless this is a dedicated server: the
-- listen socket binds every interface, which is only safe where Docker publishes it to loopback alone.
function Link.listen(port, matchKey, secret)
    local dedicated = os.getenv("KYBER_DEDICATED_SERVER")
    if dedicated == nil or dedicated == "" or dedicated == "0" then
        print("gc-conquest: link listen refused outside a dedicated server")
        return nil
    end
    return new("listen", port, matchKey, secret)
end

-- True for a queued line that carries a match event, which must survive a full queue.
local function isEvent(line)
    return string.find(line, '"t":"event"', 1, true) ~= nil
end

-- Queues one encoded line; while disconnected only the newest lines are kept, but match events never drop out.
function Link:sendLine(line)
    self.queue[#self.queue + 1] = line
    while #self.queue > Link.MAX_QUEUE do
        local oldest = nil
        for index, queued in ipairs(self.queue) do
            if not isEvent(queued) then
                oldest = index
                break
            end
        end
        if oldest == nil then
            break
        end
        table.remove(self.queue, oldest)
    end
end

-- Queues one message for the master.
function Link:send(message)
    self:sendLine(Json.encode(message) .. "\n")
end

-- The queued match events not sent yet, so a replacement link can carry them.
function Link:unsentEvents()
    local events = {}
    for _, line in ipairs(self.queue) do
        if isEvent(line) then
            events[#events + 1] = line
        end
    end
    return events
end

-- Closes every socket and stops the link.
function Link:close()
    self:dropClient()
    if self.server ~= nil then
        pcall(function()
            self.server:Close()
        end)
        self.server = nil
    end
    self.phase = "closed"
end

-- Advances connecting, sending, and reading by `dt` seconds; returns the messages the master sent.
function Link:pump(dt)
    if self.phase == "closed" then
        return {}
    end
    self.wait = self.wait - (dt or 0)
    if self.mode == "dial" then
        self:pumpDial()
    else
        self:pumpListen()
    end
    if self.phase == "open" then
        self:flush()
    end
    if self.phase == "open" or self.phase == "greeting" then
        return self:readMessages()
    end
    return {}
end

-- Dial mode: connect when due, then send the hello ahead of anything queued.
function Link:pumpDial()
    if self.phase == "idle" and self.wait <= 0 then
        local ok, sock = pcall(SocketManager.CreateConnect, "127.0.0.1", self.port)
        if ok and sock ~= nil then
            self.sock = sock
            self.phase = "connecting"
            self.wait = Link.CONNECT_WITHIN
        else
            self:dropClient()
        end
    elseif self.phase == "connecting" then
        local ok, status = pcall(function()
            return self.sock:PollConnectionStatus()
        end)
        if not ok or status == 2 or (status ~= 1 and self.wait <= 0) then
            self:dropClient()
        elseif status == 1 then
            self.out = Json.encode({ t = "hello", matchKey = self.matchKey, secret = self.secret }) .. "\n"
            self:opened()
        end
    end
end

-- Listen mode: open the listen socket, accept one master, and wait for its hello.
function Link:pumpListen()
    if self.server == nil then
        if self.wait > 0 then
            return
        end
        local ok, server = pcall(SocketManager.Create, self.port)
        if not ok or server == nil then
            self.wait = Link.REDIAL_AFTER
            return
        end
        self.server = server
        self.phase = "listening"
    end
    local ok, client = pcall(function()
        return self.server:Accept()
    end)
    if ok and client ~= nil then
        if self.phase == "listening" then
            self.sock = client
            self.phase = "greeting"
            self.wait = Link.HELLO_WITHIN
        else
            pcall(function()
                client:Close()
            end)
        end
    end
    if self.phase == "greeting" and self.wait <= 0 then
        self:dropClient()
    end
end

-- Sends queued lines; a socket that fails for any reason but "would block" is dropped.
function Link:flush()
    if #self.queue > 0 then
        self.out = self.out .. table.concat(self.queue)
        self.queue = {}
    end
    if #self.out > Link.MAX_OUT then
        self:dropClient()
        return
    end
    if self.out == "" then
        return
    end
    local ok, sent = pcall(function()
        return self.sock:Send(self.out)
    end)
    if ok then
        self.out = string.sub(self.out, (tonumber(sent) or #self.out) + 1)
    elseif not string.find(tostring(sent), Link.WOULD_BLOCK, 1, true) then
        self:dropClient()
    end
end

-- Reads what has arrived and returns every complete, readable message.
function Link:readMessages()
    for _ = 1, Link.MAX_READS do
        local ok, data = pcall(function()
            return self.sock:Recv(Link.CHUNK)
        end)
        if not ok or data == "" then
            self:dropClient()
            return {}
        end
        if data == nil then
            break
        end
        self.inbox = self.inbox .. data
    end
    return self:takeLines()
end

-- Splits complete lines off the read buffer and decodes them; the hello is checked, not returned.
function Link:takeLines()
    local messages = {}
    while self.sock ~= nil do
        local stop = string.find(self.inbox, "\n", 1, true)
        if stop == nil then
            if #self.inbox > Link.MAX_LINE then
                self:dropClient()
            end
            break
        end
        local line = string.sub(self.inbox, 1, stop - 1)
        self.inbox = string.sub(self.inbox, stop + 1)
        local ok, message = pcall(JsonDecode.decode, line)
        if ok and type(message) == "table" then
            if self.phase == "greeting" then
                self:greet(message)
            else
                messages[#messages + 1] = message
            end
        end
    end
    return messages
end

-- Opens the link when the master's hello names this match and its secret; anything else hangs up.
function Link:greet(message)
    if message.t == "hello" and message.matchKey == self.matchKey and message.secret == self.secret then
        self:opened()
    else
        self:dropClient()
    end
end

-- Marks the connection open; `opens` counts connections so readers can tell a fresh one.
function Link:opened()
    self.phase = "open"
    self.opens = self.opens + 1
end

-- Closes the connection to the master; dial mode retries later, listen mode waits for the next one.
function Link:dropClient()
    if self.sock ~= nil then
        pcall(function()
            self.sock:Close()
        end)
        self.sock = nil
    end
    self.out = ""
    self.inbox = ""
    if self.phase == "closed" then
        return
    end
    if self.mode == "dial" then
        self.phase = "idle"
        self.wait = Link.REDIAL_AFTER
    else
        self.phase = "listening"
    end
end

return Link
