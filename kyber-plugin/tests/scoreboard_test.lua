-- Tests scoreboard ranking, team totals, and the winner rule.

local T = require("testing")
local Scoreboard = require("gc/scoreboard")

T.test("scoreboard: ranks by score, eliminations, kills, fewer deaths, then name; ties share a placement", function()
    local rows = {
        x = { personaName = "Cy", score = 100, eliminations = 3, kills = 2, deaths = 1 },
        y = { personaName = "Ab", score = 100, eliminations = 3, kills = 2, deaths = 1 },
        z = { personaName = "Bo", score = 300 },
        w = { personaName = "Bot", score = 900, isBot = true },
        v = { personaName = "Di", score = 100, eliminations = 3, kills = 2, deaths = 4 },
    }
    local ranked = Scoreboard.rankedHumans(rows)
    local names, places = {}, {}
    for index, row in ipairs(ranked) do
        names[index] = row.personaName
        places[index] = row.placement
    end
    T.eq(names, { "Bo", "Ab", "Cy", "Di" })
    T.eq(places, { 1, 2, 2, 4 })
end)

T.test("scoreboard: team totals count roster humans and bots, skip other teams; kills fall back to eliminations", function()
    local score, kills = Scoreboard.teamTotals({
        { team = 1, score = 10, kills = 2, playerID = "0" },
        { team = 1, score = 5, eliminations = 4, playerID = "1" },
        { team = 2, score = 7, kills = 1, playerID = "2" },
        { team = 2, score = 99, kills = 9, isBot = true },
        { team = 3, score = 50, playerID = "3" },
    })
    T.eq(score, { ["1"] = 15, ["2"] = 106 })
    T.eq(kills, { ["1"] = 6, ["2"] = 10 })
end)

T.test("scoreboard: higher score wins, then kills; equal totals tie", function()
    T.eq({ Scoreboard.winner({ ["1"] = 5, ["2"] = 9 }, { ["1"] = 9, ["2"] = 0 }) }, { 2, 1, false })
    T.eq({ Scoreboard.winner({ ["1"] = 5, ["2"] = 5 }, { ["1"] = 3, ["2"] = 2 }) }, { 1, 2, false })
    T.eq({ Scoreboard.winner({ ["1"] = 5, ["2"] = 5 }, { ["1"] = 2, ["2"] = 2 }) }, { [3] = true })
end)

T.test("scoreboard: the mode's declared winner beats the scoreboard", function()
    local score, kills = { ["1"] = 50244, ["2"] = 53159 }, { ["1"] = 98, ["2"] = 92 }
    T.eq({ Scoreboard.result(1, score, kills) }, { 1, 2, false, "game" })
    T.eq({ Scoreboard.result(2, { ["1"] = 9, ["2"] = 1 }, kills) }, { 2, 1, false, "game" })
    T.eq({ Scoreboard.result(0, score, kills) }, { [3] = true, [4] = "game" })
    T.eq({ Scoreboard.result(nil, score, kills) }, { 2, 1, false, "scoreboard" })
end)
