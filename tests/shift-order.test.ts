import { describe, expect, it } from "vitest";
import { compareShiftTemplates } from "@/lib/shift-order";

describe("shift order", () => {
  it("puts AM first, then PM, 6–10, and NOC, whatever order they were created in", () => {
    const twelve = [
      { name: "NOC", startTime: "18:00", endTime: "06:00", sortOrder: 0 },
      { name: "6-10", startTime: "18:00", endTime: "22:00", sortOrder: 1 },
      { name: "AM", startTime: "06:00", endTime: "18:00", sortOrder: 2 },
    ];
    expect([...twelve].sort(compareShiftTemplates).map((t) => t.name)).toEqual(["AM", "6-10", "NOC"]);
    const eight = [
      { name: "NOC", startTime: "21:00", endTime: "05:00", sortOrder: 0 },
      { name: "PM", startTime: "13:00", endTime: "21:00", sortOrder: 1 },
      { name: "AM", startTime: "05:00", endTime: "13:00", sortOrder: 2 },
    ];
    expect([...eight].sort(compareShiftTemplates).map((t) => t.name)).toEqual(["AM", "PM", "NOC"]);
  });
});
