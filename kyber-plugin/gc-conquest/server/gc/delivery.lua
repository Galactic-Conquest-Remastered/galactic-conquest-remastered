-- Sends wire lines to one player's client over admin chat and to this process's own Kyber.dll store.

local Wire = require("gc/wire")

local Delivery = {}
Delivery.__index = Delivery

-- New sender; the GCU1 generation counter lives for the whole process.
function Delivery.new()
    return setmetatable({ unlockGeneration = 0 }, Delivery)
end

-- Sends one admin-chat line to a player.
function Delivery:chat(player, line)
    pcall(function()
        player:SendChatMessage(line)
    end)
end

-- Pushes lines into this process's Kyber.dll store (the listen host's own client); announce logs one summary line.
-- One log line per batch, not per line: every log write is synchronous on the game thread, and a full resend is
-- hundreds of lines in one tick.
function Delivery:pushLocal(lines, announce)
    for _, line in ipairs(lines) do
        pcall(function()
            Console.PushReinforcements(line)
        end)
    end
    if announce and #lines > 0 then
        print("gc-conquest: pushed " .. #lines .. " GCR line(s) locally")
    end
end

-- Pushes locally and chats each GCR1 line to one player, then logs one summary line.
function Delivery:sendGcr(player, lines)
    if player == nil or type(lines) ~= "table" then
        return
    end
    for _, line in ipairs(lines) do
        pcall(function()
            Console.PushReinforcements(line)
        end)
        self:chat(player, line)
    end
    if #lines > 0 then
        local ok, name = pcall(function()
            return player.name
        end)
        print("gc-conquest: sent " .. #lines .. " GCR line(s) to " .. tostring(ok and name or "?"))
    end
end

-- GCU1 lines for a revoked list under the next generation number, tagged for a team when one is given.
function Delivery:nextUnlockLines(revoked, team)
    self.unlockGeneration = self.unlockGeneration + 1
    return Wire.unlockLines(revoked, self.unlockGeneration, team)
end

return Delivery
