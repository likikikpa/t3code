import { ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { isClaudeModel, isGeminiAgyProvider } from "./ProviderInstanceIcon";

const acpRegistry = ProviderDriverKind.make("acpRegistry");
const codex = ProviderDriverKind.make("codex");
const claudeAgent = ProviderDriverKind.make("claudeAgent");

describe("isClaudeModel", () => {
  it("matches Claude model slugs and display names case-insensitively", () => {
    expect(isClaudeModel({ modelSlug: "claude-opus-5-5" })).toBe(true);
    expect(isClaudeModel({ modelSlug: "claude-sonnet-5-5" })).toBe(true);
    expect(isClaudeModel({ modelName: "Claude Opus 5.5" })).toBe(true);
    expect(isClaudeModel({ modelSlug: "agy/CLAUDE-sonnet", modelName: "Sonnet" })).toBe(true);
  });

  it("returns false for Gemini, AGY orchestrator models, and other non-Claude models", () => {
    expect(isClaudeModel({ modelSlug: "gemini-4-neon", modelName: "Gemini 4 Neon" })).toBe(false);
    expect(
      isClaudeModel({
        modelSlug: "agy-orchestrator:claude-opus-5-5",
        modelName: "Orchestrator · Claude Opus 5.5",
      }),
    ).toBe(false);
    expect(
      isClaudeModel({
        modelSlug: "agy-orchestrator:gemini-4-neon",
        modelName: "Orchestrator · Gemini 4 Neon",
      }),
    ).toBe(false);
    expect(isClaudeModel({ modelSlug: "gpt-5", modelName: "GPT-5" })).toBe(false);
    expect(isClaudeModel({})).toBe(false);
  });
});

describe("isGeminiAgyProvider", () => {
  it("matches AGY Harness and Gemini display names for ACP registry providers", () => {
    expect(
      isGeminiAgyProvider({
        driverKind: acpRegistry,
        displayName: "AGY Harness",
      }),
    ).toBe(true);

    expect(
      isGeminiAgyProvider({
        driverKind: acpRegistry,
        displayName: "  AGY  ",
      }),
    ).toBe(true);

    expect(
      isGeminiAgyProvider({
        driverKind: acpRegistry,
        displayName: "AGY Custom Bridge",
      }),
    ).toBe(true);

    expect(
      isGeminiAgyProvider({
        driverKind: acpRegistry,
        displayName: "Google Gemini ACP",
      }),
    ).toBe(true);
  });

  it("matches AGY and Gemini ACP registry agent IDs without an official registry icon URL", () => {
    expect(
      isGeminiAgyProvider({
        driverKind: acpRegistry,
        displayName: "Custom Provider",
        acpRegistryAgentId: "agy-harness",
      }),
    ).toBe(true);

    expect(
      isGeminiAgyProvider({
        driverKind: acpRegistry,
        displayName: "Custom Provider",
        acpRegistryAgentId: "  ANTIGRAVITY-ACP  ",
      }),
    ).toBe(true);

    expect(
      isGeminiAgyProvider({
        driverKind: acpRegistry,
        displayName: "Custom Provider",
        acpRegistryAgentId: "gemini",
      }),
    ).toBe(true);

    expect(
      isGeminiAgyProvider({
        driverKind: acpRegistry,
        displayName: "Custom Provider",
        acpRegistryAgentId: "agy-local",
      }),
    ).toBe(true);

    expect(
      isGeminiAgyProvider({
        driverKind: acpRegistry,
        displayName: "Custom Provider",
        acpRegistryAgentId: "gemini-cli",
      }),
    ).toBe(true);
  });

  it("returns false for generic ACP registry agents with or without an official iconUrl", () => {
    expect(
      isGeminiAgyProvider({
        driverKind: acpRegistry,
        displayName: "Custom ACP Agent",
        acpRegistryAgentId: "custom-agent",
      }),
    ).toBe(false);

    expect(
      isGeminiAgyProvider({
        driverKind: acpRegistry,
        displayName: "Pi ACP",
        acpRegistryAgentId: "pi-acp",
        acpRegistryIconUrl: "https://cdn.agentclientprotocol.com/registry/v1/latest/pi-acp.svg",
      }),
    ).toBe(false);

    expect(
      isGeminiAgyProvider({
        driverKind: acpRegistry,
        displayName: "AGY Harness",
        acpRegistryAgentId: "agy-harness",
        acpRegistryIconUrl:
          "https://cdn.agentclientprotocol.com/registry/v1/latest/agy-harness.svg",
      }),
    ).toBe(false);

    expect(
      isGeminiAgyProvider({
        driverKind: acpRegistry,
        displayName: "AGY Harness",
        acpRegistryIconUrl: "https://example.com/unofficial.svg",
      }),
    ).toBe(true);
  });

  it("returns false for non-ACP providers", () => {
    expect(
      isGeminiAgyProvider({
        driverKind: codex,
        displayName: "AGY Harness",
        acpRegistryAgentId: "agy-harness",
      }),
    ).toBe(false);

    expect(
      isGeminiAgyProvider({
        driverKind: claudeAgent,
        displayName: "Gemini",
        acpRegistryAgentId: "gemini",
      }),
    ).toBe(false);
  });
});
