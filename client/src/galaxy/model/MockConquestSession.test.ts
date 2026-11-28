// The ?mock session: picks the fixture view for the seat and preview flags, and acks commands without rules.
import { describe, expect, it } from "vitest";
import { MockConquestSession } from "./MockConquestSession.js";

describe("MockConquestSession", () => {
  it("serves the planning view of the requested seat as connected", async () => {
    const session = await MockConquestSession.create("2");
    const snapshot = session.getSnapshot();
    expect(snapshot.status).toBe("connected");
    expect(snapshot.view?.phase).toBe("planning");
    expect(snapshot.localPlayer).toMatchObject({ playerID: "2", name: "Wedge_A", side: "a", isCommander: false });
    expect(session.seat()).toBeNull();
  });

  it("maps preview flags to their fixture views", () => {
    expect(MockConquestSession.fixtureFor("0", { battle: true })).toBe("view-battle");
    expect(MockConquestSession.fixtureFor("0", { defeat: "campaign" })).toBe("view-gameover-loser");
    expect(MockConquestSession.fixtureFor("0", { victory: "campaign" })).toBe("view-gameover-winner");
    expect(MockConquestSession.fixtureFor("0", { cmdrHealth: "losing" })).toBe("view-cmdr-losing");
    expect(MockConquestSession.fixtureFor("0", { election: "ballot" })).toBe("view-ballot");
    expect(MockConquestSession.fixtureFor("3", {})).toBe("view-planning-seat3");
  });

  it("previews a local link warning", async () => {
    const session = await MockConquestSession.create("0", { connHealth: "losing" });
    expect(session.getSnapshot().localConnection?.status).toBe("losing");
  });

  it("acks every command and leaves the view alone", async () => {
    const session = await MockConquestSession.create("0");
    const before = session.getSnapshot().view;
    const result = await session.commands.setOrder("1", "corellia");
    expect(result.isOk).toBe(true);
    expect(session.getSnapshot().view).toBe(before);
  });

  it("marks itself disconnected on dispose", async () => {
    const session = await MockConquestSession.create("0");
    session.dispose();
    expect(session.getSnapshot().status).toBe("disconnected");
  });
});
