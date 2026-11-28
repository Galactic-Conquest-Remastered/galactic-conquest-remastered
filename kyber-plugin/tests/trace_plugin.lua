-- Runs one scenario against a plugin tree and prints its full call trace (for before/after diffs).
-- Usage: lua trace_plugin.lua <testsDir> <pluginRoot> <scenario>

local testsDir, pluginRoot, scenarioName = arg[1], arg[2], arg[3]
package.path = testsDir .. "/?.lua;" .. package.path
local FakeKyber = require("fake_kyber")
local Scenarios = require("scenarios")

local scenario = Scenarios[scenarioName]
if scenario == nil then
    error("unknown scenario " .. tostring(scenarioName))
end
local realPrint = print
local env = FakeKyber.new()
local files = {}
env.pluginRoot = pluginRoot
env:install(pluginRoot, files)
env.load = function()
    env:loadPlugin(pluginRoot)
end
scenario(env, files)
for _, line in ipairs(env.trace) do
    realPrint(line)
end
