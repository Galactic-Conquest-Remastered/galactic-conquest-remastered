-- Tests the JSON encoder and the HTTP/1.0 POST state machine against a fake socket.

local T = require("testing")
local FakeKyber = require("fake_kyber")
local JsonDecode = require("common/json_decode")
local Json = require("common/json")

T.test("json: scalars, escapes, and non-finite numbers", function()
    T.eq(Json.encode(nil), "null")
    T.eq(Json.encode(true), "true")
    T.eq(Json.encode(312.5), "312.5")
    T.eq(Json.encode(3), "3")
    T.eq(Json.encode(0 / 0), "0")
    T.eq(Json.encode(math.huge), "0")
    T.eq(Json.encode('a"b\\c\n\r\t\1'), '"a\\"b\\\\c\\n\\r\\t\\u0001"')
end)

T.test("json: unicode escapes decode without the utf8 library", function()
    local saved = utf8
    utf8 = nil
    local ok, value = pcall(JsonDecode.decode, '"caf\\u00e9 \\u20ac"')
    utf8 = saved
    T.ok(ok, tostring(value))
    T.eq(value, "caf\u{e9} \u{20ac}")
end)

T.test("json: arrays, marked empty arrays, and objects", function()
    T.eq(Json.encode({ 1, 2, "x" }), '[1,2,"x"]')
    T.eq(Json.encode({}), "[]")
    T.eq(Json.encode(Json.array({})), "[]")
    T.eq(Json.encode({ key = "v" }), '{"key":"v"}')
    T.eq(Json.encode({ [1] = "a", [3] = "c" }), "{}")
    local body = { kind = "match-end", players = Json.array({ { personaName = "Ada", isBot = false } }), score = { ["1"] = 4 } }
    T.eq(JsonDecode.decode(Json.encode(body)), body)
end)

-- Loads a fresh common/http with the fake Kyber globals installed, runs body, and restores the globals.
local function withHttp(env, body)
    local saved = { print = print, getenv = os.getenv, searchers = package.searchers, loaded = package.loaded["common/http"] }
    local searchers = package.searchers
    env:install(env.pluginRoot, {})
    package.searchers = searchers
    package.loaded["common/http"] = nil
    local Http = require("common/http")
    local ok, err = pcall(body, Http)
    print, os.getenv, package.searchers = saved.print, saved.getenv, saved.searchers
    package.loaded["common/http"] = saved.loaded
    if not ok then
        error(err, 0)
    end
end

T.test("http: enqueue prints one GC_EVENT line and POSTs with the secret header", function()
    local env = FakeKyber.new()
    env.pluginRoot = PLUGIN_ROOT
    withHttp(env, function(Http)
        Http.configure(4100, "s3cret")
        Http.enqueue('{"a":1,\n"b":2}')
        Http.pump(10)
    end)
    T.eq(env.trace[1], 'print GC_EVENT {"a":1,"b":2}')
    T.eq(env.trace[2], "socket connect 127.0.0.1:4100")
    T.eq(env.trace[3], "socket send POST /gc/kyber/event HTTP/1.0\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nX-Gc-Secret: s3cret\r\nContent-Length: 14\r\nConnection: close\r\n\r\n{\"a\":1,\n\"b\":2}")
    T.eq(env.trace[#env.trace], "socket close")
end)

T.test("http: a 5xx reply is retried with backoff and dropped after MAX_TRIES; nothing is sent without a secret", function()
    local env = FakeKyber.new()
    env.pluginRoot = PLUGIN_ROOT
    env.httpReply = "HTTP/1.1 503 Busy\r\n\r\n"
    local tries
    withHttp(env, function(Http)
        tries = Http.MAX_TRIES
        Http.configure(4100, "s3cret")
        Http.enqueue("{}")
        for _ = 1, 400 do
            Http.pump(4)
            Http.advance(1)
        end
    end)
    local connects = 0
    for _, line in ipairs(env.trace) do
        if line == "socket connect 127.0.0.1:4100" then
            connects = connects + 1
        end
    end
    T.eq(connects, tries)
    T.contains(table.concat(env.trace, "\n"), "dropped event (status 503)")

    local idle = FakeKyber.new()
    idle.pluginRoot = PLUGIN_ROOT
    withHttp(idle, function(Http)
        Http.reset()
        Http.enqueue("{}")
        Http.pump(10)
    end)
    T.eq(idle.trace, { "print GC_EVENT {}" })
end)
