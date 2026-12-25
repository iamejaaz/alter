import { invoke } from "@tauri-apps/api/core";
import { codexModels } from "./api";
import type { Profile } from "./store";

const small = new Map<Profile, Promise<string | undefined>>();

const smallModel = (alterProfile: Profile) => {
  const known = small.get(alterProfile);
  if (known) return known;
  const read = codexModels(alterProfile).then(models => models.find(m => /(^|-)(luna|mini)(-|$)/.test(m.id))?.id);
  small.set(alterProfile, read);
  read.catch(() => small.delete(alterProfile));
  return read;
};

export async function askSmallCodex(baseUrl: string, alterProfile: Profile, system: string, prompt: string): Promise<string> {
  const model = await smallModel(alterProfile);
  return model ? invoke<string>("complete_once", { baseUrl, apiKey: "", alterProfile, model, system, prompt }) : "";
}
