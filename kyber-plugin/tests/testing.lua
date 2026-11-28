-- Minimal test registry and deep-equality assertions for the plugin test suite.

local describe = require("fake_kyber").describe

local Testing = { cases = {} }

-- Registers one named test case.
function Testing.test(name, body)
    Testing.cases[#Testing.cases + 1] = { name = name, body = body }
end

-- Fails unless actual and expected are deeply equal.
function Testing.eq(actual, expected, label)
    local left, right = describe(actual), describe(expected)
    if left ~= right then
        error((label or "values differ") .. "\n  expected: " .. right .. "\n  actual:   " .. left, 2)
    end
end

-- Fails unless value is truthy.
function Testing.ok(value, label)
    if not value then
        error(label or "expected a truthy value", 2)
    end
end

-- Fails unless haystack contains needle as a plain substring.
function Testing.contains(haystack, needle, label)
    if type(haystack) ~= "string" or not string.find(haystack, needle, 1, true) then
        error((label or "substring missing") .. ": " .. tostring(needle) .. " in " .. tostring(haystack), 2)
    end
end

-- Runs every registered case and returns the number of failures.
function Testing.run()
    local failures = 0
    for _, case in ipairs(Testing.cases) do
        local ok, err = pcall(case.body)
        if ok then
            io.write("ok   ", case.name, "\n")
        else
            failures = failures + 1
            io.write("FAIL ", case.name, "\n  ", tostring(err), "\n")
        end
    end
    io.write(string.format("%d passed, %d failed\n", #Testing.cases - failures, failures))
    return failures
end

return Testing
