import { expect, it } from "vitest";
import { typeset } from "./utils";

it("sets the controller's straight quotes as the rest of the dashboard's are", () => {
  expect(typeset("The zone's probe hasn't moved.")).toBe("The zone’s probe hasn’t moved.");
  expect(typeset("reads 'unavailable' (or 'unknown')")).toBe("reads ‘unavailable’ (or ‘unknown’)");
  expect(typeset('Read "Blocked by" first')).toBe("Read “Blocked by” first");
  expect(typeset("55% to 58%")).toBe("55% to 58%");
});
