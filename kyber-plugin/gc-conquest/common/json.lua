-- Encodes Lua values as JSON for the match-event POST body.

local Json = {}

-- Marks a table so an empty list encodes as [] rather than {}.
function Json.array(list)
    local copy = {}
    if type(list) == "table" then
        for i, value in ipairs(list) do
            copy[i] = value
        end
    end
    return setmetatable(copy, { __jsontype = "array" })
end

-- Marks a table so it always encodes as an object, {} when empty, rather than [].
function Json.object(map)
    local copy = {}
    if type(map) == "table" then
        for key, value in pairs(map) do
            copy[key] = value
        end
    end
    return setmetatable(copy, { __jsontype = "object" })
end

-- Escapes a string as a JSON string literal.
local function encodeString(value)
    local out = { '"' }
    for i = 1, #value do
        local byte = string.byte(value, i)
        local ch = string.sub(value, i, i)
        if ch == '"' or ch == "\\" then
            out[#out + 1] = "\\"
            out[#out + 1] = ch
        elseif ch == "\n" then
            out[#out + 1] = "\\n"
        elseif ch == "\r" then
            out[#out + 1] = "\\r"
        elseif ch == "\t" then
            out[#out + 1] = "\\t"
        elseif byte < 32 then
            out[#out + 1] = string.format("\\u%04x", byte)
        else
            out[#out + 1] = ch
        end
    end
    out[#out + 1] = '"'
    return table.concat(out)
end

-- Encodes a finite number, or 0 for nan and inf.
local function encodeNumber(value)
    if value ~= value or value == math.huge or value == -math.huge then
        return "0"
    end
    return string.format("%.10g", value)
end

-- True when the table should be a JSON array.
local function isArray(value)
    local meta = getmetatable(value)
    if type(meta) == "table" and meta.__jsontype == "array" then
        return true
    end
    if type(meta) == "table" and meta.__jsontype == "object" then
        return false
    end
    local count = 0
    local max = 0
    for key, _ in pairs(value) do
        if type(key) ~= "number" or key < 1 or key ~= math.floor(key) then
            return false
        end
        count = count + 1
        if key > max then
            max = key
        end
    end
    return count == max
end

-- Encodes one JSON value.
local function encode(value)
    local kind = type(value)
    if kind == "nil" then
        return "null"
    end
    if kind == "boolean" then
        if value then
            return "true"
        end
        return "false"
    end
    if kind == "number" then
        return encodeNumber(value)
    end
    if kind == "string" then
        return encodeString(value)
    end
    if kind ~= "table" then
        return "null"
    end
    if isArray(value) then
        local parts = {}
        for _, item in ipairs(value) do
            parts[#parts + 1] = encode(item)
        end
        return "[" .. table.concat(parts, ",") .. "]"
    end
    local keys = {}
    for key, item in pairs(value) do
        if item ~= nil and type(key) == "string" then
            keys[#keys + 1] = key
        end
    end
    table.sort(keys)
    local parts = {}
    for index, key in ipairs(keys) do
        parts[index] = encodeString(key) .. ":" .. encode(value[key])
    end
    return "{" .. table.concat(parts, ",") .. "}"
end

-- Encodes a Lua value as one JSON text.
function Json.encode(value)
    return encode(value)
end

return Json
