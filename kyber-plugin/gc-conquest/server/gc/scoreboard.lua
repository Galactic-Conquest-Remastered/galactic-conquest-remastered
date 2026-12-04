-- Ranks roster rows, sums team totals, and picks the winner for the match-end body.

local Scoreboard = {}

-- True when left ranks above right: score, eliminations, kills, fewer deaths, then persona name.
function Scoreboard.ranksAbove(left, right)
    if (left.score or 0) ~= (right.score or 0) then
        return (left.score or 0) > (right.score or 0)
    end
    if (left.eliminations or 0) ~= (right.eliminations or 0) then
        return (left.eliminations or 0) > (right.eliminations or 0)
    end
    if (left.kills or 0) ~= (right.kills or 0) then
        return (left.kills or 0) > (right.kills or 0)
    end
    if (left.deaths or 0) ~= (right.deaths or 0) then
        return (left.deaths or 0) < (right.deaths or 0)
    end
    return (left.personaName or "") < (right.personaName or "")
end

-- True when two rows share a placement (equal on every ranked stat except the name).
local function sameStanding(left, right)
    return (left.score or 0) == (right.score or 0)
        and (left.eliminations or 0) == (right.eliminations or 0)
        and (left.kills or 0) == (right.kills or 0)
        and (left.deaths or 0) == (right.deaths or 0)
end

-- Non-bot rows sorted by rank; sets row.placement, with ties sharing the first index of their group.
function Scoreboard.rankedHumans(rows)
    local list = {}
    for _, row in pairs(rows) do
        if row.isBot ~= true then
            list[#list + 1] = row
        end
    end
    table.sort(list, Scoreboard.ranksAbove)
    local rank = 1
    for i, row in ipairs(list) do
        if i > 1 and not sameStanding(list[i - 1], row) then
            rank = i
        end
        row.placement = rank
    end
    return list
end

-- Summed score and kills on teams 1 and 2, keyed "1" and "2": bots and the roster's humans count; a human the
-- campaign roster does not know (a stranger on the server) never does.
function Scoreboard.teamTotals(rows)
    local score = { ["1"] = 0, ["2"] = 0 }
    local kills = { ["1"] = 0, ["2"] = 0 }
    for _, row in pairs(rows) do
        local counted = row.isBot == true or row.playerID ~= nil
        if counted and (row.team == 1 or row.team == 2) then
            local key = tostring(math.floor(row.team))
            score[key] = score[key] + (row.score or 0)
            kills[key] = kills[key] + (row.kills or row.eliminations or 0)
        end
    end
    return score, kills
end

-- Winner team, loser team, and tie flag: higher score wins, then higher kills; equal totals tie.
function Scoreboard.winner(score, kills)
    -- True when team beats other on score, then kills.
    local function better(team, other)
        if score[team] ~= score[other] then
            return score[team] > score[other]
        end
        return kills[team] > kills[other]
    end
    if better("1", "2") then
        return 1, 2, false
    end
    if better("2", "1") then
        return 2, 1, false
    end
    return nil, nil, true
end

-- Winner, loser, tie flag and source: the mode's own declaration (1, 2, or 0 for a draw) as "game"; without one,
-- the score-then-kills guess as "scoreboard".
function Scoreboard.result(declared, score, kills)
    if declared == 1 then
        return 1, 2, false, "game"
    end
    if declared == 2 then
        return 2, 1, false, "game"
    end
    if declared == 0 then
        return nil, nil, true, "game"
    end
    local winner, loser, tie = Scoreboard.winner(score, kills)
    return winner, loser, tie, "scoreboard"
end

return Scoreboard
