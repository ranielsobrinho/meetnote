import { describe, expect, it } from "vitest";
import { PactlDevices } from "../../../src/infrastructure/audio/PactlDevices.js";

function fakeExec(outputs: Record<string, string>) {
  return async (cmd: string, args: string[]): Promise<string> => {
    if (cmd !== "pactl") throw new Error(`unexpected cmd ${cmd}`);
    const key = args.join(" ");
    const out = outputs[key];
    if (out === undefined) throw new Error(`pactl ${key} failed`);
    return out;
  };
}

describe("PactlDevices", () => {
  it("resolves default source and sink monitor", async () => {
    const pactl = new PactlDevices(
      fakeExec({
        "get-default-source": "alsa_input.usb-mic.analog-stereo\n",
        "get-default-sink": "alsa_output.pci-0000.analog-stereo\n",
      }),
    );
    expect(await pactl.getDefaultSource()).toBe(
      "alsa_input.usb-mic.analog-stereo",
    );
    expect(await pactl.monitorOfDefaultSink()).toBe(
      "alsa_output.pci-0000.analog-stereo.monitor",
    );
  });

  it("lists sources and sinks from short output", async () => {
    const pactl = new PactlDevices(
      fakeExec({
        "list short sources":
          "48\talsa_input.pci.mono\n52\t@DEFAULT_SOURCE@\tmodule\n",
        "list short sinks": "33\talsa_output.pci.analog-stereo\tmodule\n",
      }),
    );
    expect(await pactl.listSources()).toEqual([
      "alsa_input.pci.mono",
      "@DEFAULT_SOURCE@",
    ]);
    expect(await pactl.listSinks()).toEqual(["alsa_output.pci.analog-stereo"]);
  });
});
