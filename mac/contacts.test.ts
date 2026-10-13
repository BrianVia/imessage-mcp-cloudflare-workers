import { expect, test } from "bun:test";
import { normalizeHandle } from "./contacts";

test("normalizeHandle", () => {
  expect(normalizeHandle("(000) 000-0001")).toBe("+10000000001");
  expect(normalizeHandle("1-000-000-0001")).toBe("+10000000001");
  expect(normalizeHandle("+99 00 0000 0001")).toBe("+990000000001");
  expect(normalizeHandle("+10000000001")).toBe("+10000000001");
  expect(normalizeHandle(" Brian@Example.COM ")).toBe("brian@example.com");
  expect(normalizeHandle("22395")).toBe("22395");
});
