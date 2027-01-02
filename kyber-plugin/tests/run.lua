-- Runs the gc-conquest plugin test suite with any Lua 5.5 interpreter: lua kyber-plugin/tests/run.lua

local testsDir = string.match(arg[0], "^(.*)[/\\][^/\\]*$") or "."
PLUGIN_ROOT = testsDir .. "/../gc-conquest"
package.path = testsDir .. "/?.lua;" .. package.path

-- Resolves plugin modules the way Kyber's ScriptLoader does: common/* from the root, everything else from server/.
table.insert(package.searchers, 2, function(name)
    local path = name
    if string.sub(path, 1, 7) ~= "common/" then
        path = "server/" .. path
    end
    if not string.find(path, ".lua", 1, true) then
        path = path .. ".lua"
    end
    return loadfile(PLUGIN_ROOT .. "/" .. path)
end)

for _, suite in ipairs({ "wire_test", "ledger_test", "bot_pool_test", "bot_limits_test", "bot_aim_test", "scoreboard_test", "score_limit_test", "preround_test", "match_config_test", "lobby_test", "transport_test", "link_test", "chat_relay_test", "scenario_test", "review_test" }) do
    require(suite)
end

os.exit(require("testing").run() == 0 and 0 or 1)
