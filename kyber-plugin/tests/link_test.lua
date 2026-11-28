-- Tests the chat link against scripted sockets: dialing, listening, the hello check, partial sends, and redials.

local T = require("testing")
local JsonDecode = require("common/json_decode")

-- A scripted socket: Recv hands out `incoming` chunks, Send records and may send only part or fail.
local function socket(log, script)
    local sock = { incoming = script.incoming or {}, sent = {}, closed = false }
    function sock:PollConnectionStatus()
        return script.status or 1
    end
    function sock:Send(data)
        if script.sendError then
            error(script.sendError)
        end
        local count = math.min(#data, script.sendLimit or #data)
        self.sent[#self.sent + 1] = string.sub(data, 1, count)
        return count
    end
    function sock:Recv(_)
        return table.remove(self.incoming, 1)
    end
    function sock:Close()
        self.closed = true
        log[#log + 1] = "close"
    end
    function sock:Accept()
        return table.remove(script.clients or {}, 1)
    end
    return sock
end

-- Runs body with a fresh Link module, a fake SocketManager, and env vars; real globals are restored after.
local function withLink(vars, body)
    local saved = { SocketManager = SocketManager, getenv = os.getenv, print = print, loaded = package.loaded["common/link"] }
    local log = {}
    os.getenv = function(name)
        return vars[name]
    end
    print = function(text)
        log[#log + 1] = "print " .. tostring(text)
    end
    package.loaded["common/link"] = nil
    local ok, err = pcall(body, require("common/link"), log)
    SocketManager, os.getenv, print = saved.SocketManager, saved.getenv, saved.print
    package.loaded["common/link"] = saved.loaded
    if not ok then
        error(err, 0)
    end
end

-- Everything a socket sent, decoded line by line.
local function sentMessages(sock)
    local messages = {}
    for line in string.gmatch(table.concat(sock.sent), "([^\n]+)\n") do
        messages[#messages + 1] = JsonDecode.decode(line)
    end
    return messages
end

T.test("link: dial sends the hello first, then queued lines, and reads the master's lines", function()
    withLink({}, function(Link, log)
        local sock = socket(log, { incoming = { '{"t":"show","team":null,"lines":["Han: hi"],', '"replay":false}\n' } })
        local dialed = nil
        SocketManager = {
            CreateConnect = function(host, port)
                dialed = host .. ":" .. port
                return sock
            end,
        }
        local link = Link.dial(4200, "match", "secret")
        link:send({ t = "said", channel = "all", team = 1, persona = "Leia", text = "go" })
        T.eq(link:pump(0), {})
        local received = link:pump(0)
        T.eq(dialed, "127.0.0.1:4200")
        T.eq(sentMessages(sock), {
            { t = "hello", matchKey = "match", secret = "secret" },
            { t = "said", channel = "all", team = 1, persona = "Leia", text = "go" },
        })
        T.eq(#received, 1)
        T.eq(received[1].lines, { "Han: hi" })
    end)
end)

T.test("link: a partial send keeps the rest, would-block waits, and a closed socket redials later", function()
    withLink({}, function(Link, log)
        local script = { sendLimit = 10, incoming = {} }
        local sockets = {}
        SocketManager = {
            CreateConnect = function()
                sockets[#sockets + 1] = socket(log, script)
                return sockets[#sockets]
            end,
        }
        local link = Link.dial(4200, "k", "s")
        link:pump(0)
        link:pump(0)
        link:pump(0)
        T.eq(#table.concat(sockets[1].sent), 20, "two pumps send ten bytes each")
        script.sendLimit, script.sendError = nil, "Failed to send to socket: 10035"
        link:pump(0)
        T.eq(sockets[1].closed, false, "would-block keeps the socket")
        script.sendError = nil
        sockets[1].incoming = { "" }
        link:pump(0)
        T.eq(sentMessages(sockets[1]), { { t = "hello", matchKey = "k", secret = "s" } }, "the rest of the hello went out")
        T.eq(sockets[1].closed, true, "the master hung up")
        link:pump(1)
        T.eq(#sockets, 1, "no redial before the wait")
        link:pump(Link.REDIAL_AFTER)
        T.eq(#sockets, 2)
    end)
end)

T.test("link: listening is refused outside a dedicated server", function()
    withLink({}, function(Link, log)
        T.eq(Link.listen(4300, "k", "s"), nil)
        T.eq(log, { "print gc-conquest: link listen refused outside a dedicated server" })
    end)
end)

T.test("link: a listening link hangs up on a wrong hello and opens on the right one", function()
    withLink({ KYBER_DEDICATED_SERVER = "1" }, function(Link, log)
        local wrong = socket(log, { incoming = { '{"t":"hello","matchKey":"k","secret":"guess"}\n' } })
        local right = socket(log, { incoming = { '{"t":"hello","matchKey":"k","secret":"s"}\n{"t":"show","team":2,"lines":["x"],"replay":true}\n' } })
        local script = { clients = { wrong, right } }
        local bound = nil
        SocketManager = {
            Create = function(port)
                bound = port
                return socket(log, script)
            end,
        }
        local link = Link.listen(4300, "k", "s")
        link:send({ t = "said", channel = "team", team = 2, persona = "Vader", text = "now" })
        T.eq(link:pump(0), {})
        T.eq(bound, 4300)
        T.eq(wrong.closed, true)
        local received = link:pump(0)
        T.eq(#received, 1)
        T.eq(received[1].team, 2)
        link:pump(0)
        T.eq(sentMessages(right), { { t = "said", channel = "team", team = 2, persona = "Vader", text = "now" } })
    end)
end)

T.test("link: a master that never says hello is dropped after the wait", function()
    withLink({ KYBER_DEDICATED_SERVER = "1" }, function(Link, log)
        local silent = socket(log, { incoming = {} })
        local script = { clients = { silent } }
        SocketManager = {
            Create = function()
                return socket(log, script)
            end,
        }
        local link = Link.listen(4300, "k", "s")
        link:pump(0)
        T.eq(silent.closed, false)
        link:pump(Link.HELLO_WITHIN + 1)
        T.eq(silent.closed, true)
    end)
end)
