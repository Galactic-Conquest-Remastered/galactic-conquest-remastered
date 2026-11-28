-- POSTs JSON event bodies to the master on 127.0.0.1 with SocketManager.CreateConnect, retrying with backoff.

local Http = {}

-- Attempts per event before it is dropped; with the backoff below they span a little over two minutes.
Http.MAX_TRIES = 12
-- Seconds before the first retry; each later retry waits twice as long, up to RETRY_MAX.
Http.RETRY_FIRST = 0.5
Http.RETRY_MAX = 30
-- Seconds a connect or a reply may take before the attempt counts as failed.
Http.STEP_TIMEOUT = 5

local queue = {}
local pending = nil
local sock = nil
local phase = "idle"
local port = 0
local secret = ""
-- Simulated seconds since load; Http.advance moves it, so waits follow the game clock.
local clock = 0
-- When the current phase started, for its timeout.
local phaseSince = 0

-- Stores the port and shared secret used for events queued from now on.
function Http.configure(ingestPort, sharedSecret)
    port = ingestPort
    secret = sharedSecret
end

-- Queues one JSON body with the current port and secret, and prints a one-line marker for the log.
function Http.enqueue(jsonBody)
    queue[#queue + 1] = { body = jsonBody, tries = 0, port = port, secret = secret, notBefore = clock }
    print("GC_EVENT " .. string.gsub(jsonBody, "[\r\n]", ""))
end

-- Moves the transport clock by dt seconds (called every server tick, also while the plugin idles).
function Http.advance(dt)
    if type(dt) == "number" and dt > 0 then
        clock = clock + dt
    end
end

-- Moves to a phase and remembers when it began.
local function enter(next)
    phase = next
    phaseSince = clock
end

-- Closes the current socket if one is open.
local function closeSock()
    if sock ~= nil then
        pcall(function()
            sock:Close()
        end)
        sock = nil
    end
end

-- Clears ingest settings and drops any in-flight socket work.
function Http.reset()
    port = 0
    secret = ""
    closeSock()
    pending = nil
    enter("idle")
    queue = {}
end

-- Drops the current payload and says why.
local function dropPending(reason)
    print("gc-conquest: dropped event (" .. reason .. ")")
    closeSock()
    pending = nil
    enter("idle")
end

-- Builds one HTTP/1.0 request with the event's own secret. Send uses strlen, so the body must not contain NUL.
local function buildRequest(event)
    return table.concat({
        "POST /gc/kyber/event HTTP/1.0\r\n",
        "Host: 127.0.0.1\r\n",
        "Content-Type: application/json\r\n",
        "X-Gc-Secret: ",
        event.secret,
        "\r\n",
        "Content-Length: ",
        tostring(#event.body),
        "\r\n",
        "Connection: close\r\n\r\n",
        event.body,
    })
end

-- Pulls the next queued body into the active slot once its retry wait is over.
local function takeNext()
    if pending == nil then
        if #queue == 0 then
            return false
        end
        pending = table.remove(queue, 1)
    end
    if clock < pending.notBefore then
        return false
    end
    enter("connect")
    return true
end

-- Counts a failed attempt and either waits to retry with backoff or drops the body.
local function failAttempt(reason)
    closeSock()
    enter("idle")
    if pending == nil then
        return
    end
    pending.tries = pending.tries + 1
    if pending.tries >= Http.MAX_TRIES then
        dropPending(reason)
        return
    end
    local wait = math.min(Http.RETRY_MAX, Http.RETRY_FIRST * 2 ^ (pending.tries - 1))
    pending.notBefore = clock + wait
end

-- True when the current phase has run longer than its timeout.
local function timedOut()
    return clock - phaseSince > Http.STEP_TIMEOUT
end

-- Advances the non-blocking POST by up to maxSteps.
function Http.pump(maxSteps)
    if SocketManager == nil then
        return
    end
    local steps = 0
    while steps < maxSteps do
        steps = steps + 1
        if phase == "idle" then
            if not takeNext() then
                return
            end
        end
        if pending.port == 0 or pending.secret == "" then
            -- Queued while no ingest was configured: it stays in the GC_EVENT log line only.
            pending = nil
            enter("idle")
            return
        end
        if phase == "connect" then
            closeSock()
            local ok, created = pcall(SocketManager.CreateConnect, "127.0.0.1", pending.port)
            if not ok or created == nil then
                failAttempt("connect")
                return
            end
            sock = created
            enter("connecting")
        elseif phase == "connecting" then
            local ok, status = pcall(function()
                return sock:PollConnectionStatus()
            end)
            if not ok or status == 2 then
                failAttempt("handshake")
                return
            end
            if status == 1 then
                enter("sending")
            elseif timedOut() then
                failAttempt("connect timeout")
                return
            end
        elseif phase == "sending" then
            local request = buildRequest(pending)
            local ok = pcall(function()
                sock:Send(request)
            end)
            if not ok then
                failAttempt("send")
                return
            end
            enter("reading")
        elseif phase == "reading" then
            local ok, data = pcall(function()
                return sock:Recv(512)
            end)
            if not ok then
                failAttempt("read")
                return
            end
            if data == "" then
                failAttempt("closed")
                return
            elseif type(data) == "string" and #data > 0 then
                local statusLine = string.match(data, "HTTP/%d%.%d (%d%d%d)")
                local code = tonumber(statusLine or "")
                closeSock()
                if code == nil or code >= 500 then
                    failAttempt("status " .. tostring(code))
                    return
                end
                if code >= 400 then
                    dropPending("status " .. tostring(code))
                    return
                end
                pending = nil
                enter("idle")
            elseif timedOut() then
                failAttempt("reply timeout")
                return
            end
        end
    end
end

return Http
