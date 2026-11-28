-- Galactic Conquest server plugin entry: loads the match config and registers the event handlers.

-- Plugin files load through Kyber's own searcher; with the default search paths every require (gc-live.lua is
-- required on each server tick) first probed a dozen files in the game folder.
package.path = ""
package.cpath = ""

local Session = require("gc/session")

local session = Session.new()
session:loadInitialConfig()

if EventManager ~= nil then
    session:listen()
else
    print("gc-conquest: EventManager missing")
end
