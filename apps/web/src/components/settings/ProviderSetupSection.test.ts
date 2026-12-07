import { ProviderDriverKind, type ProviderInstallState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { formatProviderInstallationStatus } from "./ProviderSetupSection";

const install = (overrides: Partial<ProviderInstallState> = {}): ProviderInstallState => ({
  driver: ProviderDriverKind.make("codex"),
  operationId: "op-1",
  phase: "downloading",
  downloadedBytes: 0,
  totalBytes: null,
  version: null,
  installedVersion: null,
  canRemove: false,
  message: null,
  ...overrides,
});

describe("formatProviderInstallationStatus", () => {
  it("shows an indeterminate message instead of Downloading 0.0 MB. when totalBytes is null and downloadedBytes is 0", () => {
    expect(
      formatProviderInstallationStatus({
        installation: install({
          downloadedBytes: 0,
          totalBytes: null,
          message: "Running the Codex installer.",
        }),
        name: "Codex",
        installed: false,
        usesCustomBinary: false,
        enabled: true,
      }),
    ).toBe("Running the Codex installer.");

    expect(
      formatProviderInstallationStatus({
        installation: install({
          downloadedBytes: 0,
          totalBytes: null,
          message: "   ",
        }),
        name: "Codex",
        installed: false,
        usesCustomBinary: false,
        enabled: true,
      }),
    ).toBe("Installing Codex…");
  });

  it("shows MB progress when totalBytes is null and downloadedBytes is positive", () => {
    expect(
      formatProviderInstallationStatus({
        installation: install({
          downloadedBytes: 2_500_000,
          totalBytes: null,
          message: "Downloading archive.",
        }),
        name: "Antigravity",
        installed: false,
        usesCustomBinary: false,
        enabled: true,
      }),
    ).toBe("Downloading 2.5 MB.");
  });

  it("shows downloaded of total MB when totalBytes is known", () => {
    expect(
      formatProviderInstallationStatus({
        installation: install({
          downloadedBytes: 1_500_000,
          totalBytes: 10_000_000,
        }),
        name: "Antigravity",
        installed: false,
        usesCustomBinary: false,
        enabled: true,
      }),
    ).toBe("Downloading 1.5 MB of 10.0 MB.");
  });
});
