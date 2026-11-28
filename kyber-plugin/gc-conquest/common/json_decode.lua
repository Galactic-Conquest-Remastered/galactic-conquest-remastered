-- Small strict JSON decoder: reads the master's link messages (and lets tests read event bodies).

local JsonDecode = {}

local NULL = setmetatable({}, { __tostring = function() return "null" end })
JsonDecode.null = NULL

local ESCAPES = { ['"'] = '"', ["\\"] = "\\", ["/"] = "/", b = "\b", f = "\f", n = "\n", r = "\r", t = "\t" }

-- UTF-8 bytes for one code point. Kyber's Lua does not open the utf8 library.
local function utf8Bytes(code)
    if code < 0x80 then
        return string.char(code)
    elseif code < 0x800 then
        return string.char(0xC0 + code // 0x40, 0x80 + code % 0x40)
    elseif code < 0x10000 then
        return string.char(0xE0 + code // 0x1000, 0x80 + (code // 0x40) % 0x40, 0x80 + code % 0x40)
    end
    return string.char(0xF0 + code // 0x40000, 0x80 + (code // 0x1000) % 0x40, 0x80 + (code // 0x40) % 0x40, 0x80 + code % 0x40)
end

-- The code unit of the four hex digits of a \u escape at index (after the "\u"); a JSON error when they are not hex.
local function hexUnit(text, index)
    local digits = string.match(text, "^%x%x%x%x", index)
    if digits == nil then
        error("bad unicode escape at " .. index)
    end
    return tonumber(digits, 16)
end

-- Skips whitespace and returns the next index.
local function skip(text, index)
    return string.find(text, "[^ \t\r\n]", index) or #text + 1
end

local parseValue

-- Parses a string literal starting at index (on the opening quote).
local function parseString(text, index)
    local out = {}
    index = index + 1
    while true do
        local ch = string.sub(text, index, index)
        if ch == "" then
            error("unterminated string")
        elseif ch == '"' then
            return table.concat(out), index + 1
        elseif ch == "\\" then
            local esc = string.sub(text, index + 1, index + 1)
            if esc == "u" then
                local code = hexUnit(text, index + 2)
                index = index + 6
                if code >= 0xD800 and code <= 0xDBFF and string.sub(text, index, index + 1) == "\\u" then
                    local low = hexUnit(text, index + 2)
                    if low >= 0xDC00 and low <= 0xDFFF then
                        code = 0x10000 + (code - 0xD800) * 0x400 + (low - 0xDC00)
                        index = index + 6
                    end
                end
                if code >= 0xD800 and code <= 0xDFFF then
                    code = 0xFFFD
                end
                out[#out + 1] = utf8Bytes(code)
            else
                out[#out + 1] = assert(ESCAPES[esc], "bad escape")
                index = index + 2
            end
        else
            out[#out + 1] = ch
            index = index + 1
        end
    end
end

-- Parses an object starting at index (on the opening brace).
local function parseObject(text, index)
    local result = {}
    index = skip(text, index + 1)
    if string.sub(text, index, index) == "}" then
        return result, index + 1
    end
    while true do
        local key
        key, index = parseString(text, skip(text, index))
        index = skip(text, index)
        assert(string.sub(text, index, index) == ":", "expected colon")
        result[key], index = parseValue(text, skip(text, index + 1))
        index = skip(text, index)
        local ch = string.sub(text, index, index)
        if ch == "}" then
            return result, index + 1
        end
        assert(ch == ",", "expected comma in object")
        index = index + 1
    end
end

-- Parses an array starting at index (on the opening bracket).
local function parseArray(text, index)
    local result = {}
    index = skip(text, index + 1)
    if string.sub(text, index, index) == "]" then
        return result, index + 1
    end
    while true do
        result[#result + 1], index = parseValue(text, skip(text, index))
        index = skip(text, index)
        local ch = string.sub(text, index, index)
        if ch == "]" then
            return result, index + 1
        end
        assert(ch == ",", "expected comma in array")
        index = index + 1
    end
end

-- Parses any JSON value starting at index.
function parseValue(text, index)
    local ch = string.sub(text, index, index)
    if ch == "{" then
        return parseObject(text, index)
    elseif ch == "[" then
        return parseArray(text, index)
    elseif ch == '"' then
        return parseString(text, index)
    elseif string.sub(text, index, index + 3) == "true" then
        return true, index + 4
    elseif string.sub(text, index, index + 4) == "false" then
        return false, index + 5
    elseif string.sub(text, index, index + 3) == "null" then
        return NULL, index + 4
    end
    local whole = string.match(text, "^-?%d+", index)
    assert(whole ~= nil, "unexpected character at " .. index)
    assert(not string.match(whole, "^-?0%d"), "number with a leading zero at " .. index)
    local stop = index + #whole
    if string.sub(text, stop, stop) == "." then
        local fraction = string.match(text, "^%.%d+", stop)
        assert(fraction ~= nil, "number without fraction digits at " .. index)
        stop = stop + #fraction
    end
    if string.find(string.sub(text, stop, stop), "[eE]") then
        local exponent = string.match(text, "^[eE][-+]?%d+", stop)
        assert(exponent ~= nil, "number without exponent digits at " .. index)
        stop = stop + #exponent
    end
    return tonumber(string.sub(text, index, stop - 1)), stop
end

-- Decodes one JSON text; null becomes JsonDecode.null.
function JsonDecode.decode(text)
    local value, index = parseValue(text, skip(text, 1))
    assert(skip(text, index) == #text + 1, "trailing characters")
    return value
end

return JsonDecode
