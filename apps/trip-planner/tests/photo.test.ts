import { describe, it, expect } from "bun:test";
import { photoSrc } from "../src/pages/photo";

describe("photoSrc", () => {
  it("is null for nothing and for non-web links", () => {
    expect(photoSrc("")).toBeNull();
    expect(photoSrc(null)).toBeNull();
    expect(photoSrc(undefined)).toBeNull();
    expect(photoSrc("javascript:x")).toBeNull();
  });
  it("is the proxy path with the link encoded", () => {
    expect(photoSrc("https://a/b.jpg")).toBe("./api/photo?u=https%3A%2F%2Fa%2Fb.jpg");
  });
});
