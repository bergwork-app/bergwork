import { describe, expect, it } from "vitest";
import { parseTeamsLink } from "./teams-link";

describe("Teams-Links lesen", () => {
  it("Kanal, Nachricht, Chat, Datei", () => {
    expect(parseTeamsLink("https://teams.microsoft.com/l/channel/19%3Aabc%40thread.tacv2/Allgemein?groupId=g&tenantId=t")).toEqual({ kind: "thread", threadId: "19:abc@thread.tacv2" });
    expect(parseTeamsLink("https://teams.microsoft.com/l/message/19:abc@thread.tacv2/1700000000000?tenantId=t&parentMessageId=1")).toEqual({ kind: "thread", threadId: "19:abc@thread.tacv2", messageId: "1700000000000" });
    expect(parseTeamsLink("https://teams.microsoft.com/l/chat/19%3Axyz%40thread.v2/conversations")).toEqual({ kind: "thread", threadId: "19:xyz@thread.v2" });
    expect(parseTeamsLink(`https://teams.microsoft.com/l/file/1?objectUrl=${encodeURIComponent("https://firma.sharepoint.com/sites/P/Shared Documents/Plan.pdf")}`)).toEqual({ kind: "file", url: "https://firma.sharepoint.com/sites/P/Shared Documents/Plan.pdf" });
    expect(parseTeamsLink('"https://teams.cloud.microsoft/l/channel/19%3Aabc%40thread.tacv2/X"')).toEqual({ kind: "thread", threadId: "19:abc@thread.tacv2" });
  });

  it("anderes bleibt unberührt", () => {
    expect(parseTeamsLink("https://firma.sharepoint.com/sites/P")).toBeNull();
    expect(parseTeamsLink("https://teams.microsoft.com/l/chat/0/0?users=a@b.de")).toBeNull();
    expect(parseTeamsLink("https://teams.microsoft.com.example.org/l/channel/19%3Aabc/X")).toBeNull();
    expect(parseTeamsLink("C:\\Projekte\\X")).toBeNull();
  });
});
