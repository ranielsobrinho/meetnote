import type { MeetnoteConfig } from "../../config.js";

export interface DoctorCheck {
  name: string;
  ok: boolean;
  required: boolean;
  detail?: string;
}

export async function runDoctor(
  _config: MeetnoteConfig,
): Promise<DoctorCheck[]> {
  throw new Error("doctor arrives in Task 20");
}
