import { describe, expect, test } from "bun:test";
import { loadConfig } from "$config/loader.js";

const BASE = { BITBUCKET_BASE_URL: "https://bitbucket.example.com", BITBUCKET_TOKEN: "secret-token" };

function loadInvalid(): unknown {
  return loadConfig({ ...BASE, BITBUCKET_BASE_URL: "ftp://x", BITBUCKET_TOOLS: "some", BITBUCKET_TIMEOUT_MS: "-1" });
}

describe("loadConfig", () => {
  test("applies defaults", () => {
    const { config, warnings } = loadConfig(BASE);
    expect(config).toMatchObject({
      baseUrl: "https://bitbucket.example.com",
      tools: "all",
      readOnly: false,
      timeout: 30_000,
      codeTimeout: 30_000,
    });
    expect(config.username).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  test("names every missing required variable", () => {
    expect(() => loadConfig({})).toThrow(/BITBUCKET_BASE_URL[\s\S]*BITBUCKET_TOKEN/u);
  });

  test("treats blank values as missing", () => {
    expect(() => loadConfig({ ...BASE, BITBUCKET_TOKEN: "   " })).toThrow(/BITBUCKET_TOKEN/u);
  });

  test("rejects invalid values without echoing the token", () => {
    expect(loadInvalid).toThrow(/BITBUCKET_BASE_URL[\s\S]*BITBUCKET_TOOLS[\s\S]*BITBUCKET_TIMEOUT_MS/u);
    expect(loadInvalid).not.toThrow(/secret-token/u);
  });

  test("parses switches and keeps a context path", () => {
    const { config, warnings } = loadConfig({
      ...BASE,
      BITBUCKET_BASE_URL: "https://bitbucket.example.com/bitbucket/rest/",
      BITBUCKET_READ_ONLY: "true",
      BITBUCKET_TOOLS: "code",
      BITBUCKET_USERNAME: "jdoe",
    });
    expect(config).toMatchObject({
      baseUrl: "https://bitbucket.example.com/bitbucket",
      readOnly: true,
      tools: "code",
      username: "jdoe",
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("should not end in /rest");
  });

  test("warns about plain HTTP to a remote host only", () => {
    const remote = loadConfig({ ...BASE, BITBUCKET_BASE_URL: "http://bitbucket.example.com" }).warnings;
    expect(remote).toHaveLength(1);
    expect(remote[0]).toContain("plain HTTP");
    expect(loadConfig({ ...BASE, BITBUCKET_BASE_URL: "http://127.0.0.1:7990" }).warnings).toEqual([]);
  });
});
