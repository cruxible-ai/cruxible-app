import { describe, expect, it } from "vitest";
import { consoleStep, inboxSearch, REPAIR_DOORS, repairForms } from "./repair-tools.ts";

/** The 16-tool MCP surface served by core (TOOL_PERMISSIONS in runtime/permissions.py). */
const LIVE_MCP_TOOLS = new Set([
  "cruxible_orient",
  "cruxible_query",
  "cruxible_sql",
  "cruxible_get",
  "cruxible_backlinks",
  "cruxible_next",
  "cruxible_write",
  "cruxible_proposal_list",
  "cruxible_proposal_review",
  "cruxible_proposal_approve",
  "cruxible_proposal_withdraw",
  "cruxible_proposal_activate",
  "cruxible_inbox_ack",
  "cruxible_inbox_dismiss",
  "cruxible_whoami",
  "cruxible_server_info",
]);

describe("repair forms", () => {
  it("finds the console step only for reads, from the served operation and arguments", () => {
    expect(consoleStep({ operation: "cruxible.inbox.list", target: "Line:a", arguments: { line: "a", status: "unread" } })).toEqual({ kind: "inbox", line: "a", status: "unread" });
    // no arguments: the Line target, or the whole inbox
    expect(consoleStep({ operation: "cruxible.inbox.list", target: "Line:a" })).toEqual({ kind: "inbox", line: "Line:a", status: null });
    expect(consoleStep({ operation: "cruxible.inbox.list", target: "inbox", arguments: {} })).toEqual({ kind: "inbox", line: null, status: null });
    expect(consoleStep({ operation: "cruxible.get", target: "x", arguments: { ref: "ClaimType:p" } })).toEqual({ kind: "ref", ref: "ClaimType:p" });
    expect(consoleStep({ operation: "cruxible.line.enable", target: "Line:a", arguments: { line: "a" } })).toBeNull();
    expect(consoleStep(null)).toBeNull();
    expect(inboxSearch({ kind: "inbox", line: "Line:a", status: "unread" })).toBe("?line=a&status=unread");
    expect(inboxSearch({ kind: "inbox", line: null, status: null })).toBe("");
  });

  it("prints the served command, else the command path; never SDK code; only live MCP tools; a hand edit has none", () => {
    expect(repairForms({ operation: "cruxible.rebind", command: "cruxible rebind CLM-4 --capture CAP --because BECAUSE" }, null, "Claim:CLM-4")).toEqual({
      cli: "cruxible rebind CLM-4 --capture CAP --because BECAUSE",
      served: true,
      mcp: "cruxible_write",
    });
    expect(repairForms({ operation: "cruxible.claim.retire", command: "cruxible retire CLM-1 --because BECAUSE" }, null, "Claim:CLM-1")).toEqual({
      cli: "cruxible retire CLM-1 --because BECAUSE",
      served: true,
      mcp: "cruxible_write",
    });
    // CLI-only operations have no live MCP tool on the 16-tool MCP surface
    expect(repairForms({ operation: "cruxible.line.enable", command: "cruxible line enable a" }, null, "Line:a")).toEqual({ cli: "cruxible line enable a", served: true, mcp: null });
    expect(repairForms({ operation: "cruxible.inbox.list", command: 'cx.inbox().list(line="a")' }, null, "Line:a")).toEqual({ cli: "cruxible inbox list", served: false, mcp: null });
    // withheld: CLI-only keeps mcp null even when repair_requires.tool carries a runtime permission key
    expect(repairForms(null, { operation: "cruxible.line.enable", tool: "cruxible_line_enable" }, "Line:a")).toEqual({ cli: "cruxible line enable a", served: false, mcp: null });
    // withheld MCP-backed operation surfaces its live MCP tool
    expect(repairForms(null, { operation: "cruxible.write", tool: "cruxible_write" }, "Claim:CLM-1")).toEqual({ cli: "cruxible write", served: false, mcp: "cruxible_write" });
    expect(repairForms({ operation: "hand_edit", command: null }, null, "x")).toEqual({ cli: null, served: false, mcp: null });
  });

  it("advertises only live 16-tool MCP names across every repair door", () => {
    for (const [operation, door] of Object.entries(REPAIR_DOORS)) {
      if (door?.mcp != null) {
        expect(LIVE_MCP_TOOLS.has(door.mcp), `${operation} -> ${door.mcp}`).toBe(true);
      }
    }
  });
});
