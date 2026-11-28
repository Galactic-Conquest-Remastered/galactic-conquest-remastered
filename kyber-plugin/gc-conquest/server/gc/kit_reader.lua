-- Reads a player's active kit name and logs each kind of Name-read failure once per match.

local KitReader = {}
KitReader.__index = KitReader

-- New reader with an empty failure streak.
function KitReader.new()
    return setmetatable({ missStreak = 0, missLogged = {} }, KitReader)
end

-- Counts a failed Name read and logs its class the first time it occurs.
function KitReader:noteMiss(class)
    self.missStreak = self.missStreak + 1
    if self.missLogged[class] then
        return
    end
    self.missLogged[class] = true
    print("gc-conquest: kit Name " .. class .. " x" .. tostring(self.missStreak) .. "; still trying")
end

-- Kit instance Name, else the kit type name, else nil. A failed Name read never disables later reads.
function KitReader:read(player)
    local ok, kit = pcall(function()
        return player.activeKit
    end)
    if not ok or kit == nil then
        return nil
    end
    local typeName = nil
    local okType, info = pcall(function()
        return kit.typeInfo
    end)
    if okType and info ~= nil then
        local okName, name = pcall(function()
            return info.name
        end)
        if okName and type(name) == "string" and name ~= "" then
            typeName = name
        end
    end
    local okInstance, name = pcall(function()
        return kit.Name
    end)
    if okInstance and type(name) == "string" and name ~= "" then
        self.missStreak = 0
        return name
    end
    self:noteMiss(okInstance and "blank" or "threw")
    return typeName
end

return KitReader
