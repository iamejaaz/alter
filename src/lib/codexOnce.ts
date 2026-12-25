import { invoke } from "@tauri-apps/api/core";
import { codexModels } from "./api";

const small = new Map<boolean, Promise<string | undefined>>();

const smallModel = (alterProfile: boolean) => {
  const known = small.get(alterProfile);
  if (known) return known;
  const read = codexModels(alterProfile).then(models => models.find(m => /(^|-)(luna|mini)(-|$)/.test(m.id))?.id);
  small.set(alterProfile, read);
  read.catch(() => small.delete(alterProfile));
  return read;
};

export async function askSmallCodex(baseUrl: string, alterProfile: boolean, system: string, prompt: string): Promise<string> {
  const model = await smallModel(alterProfile);
  return model ? invoke<string>("complete_once", { baseUrl, apiKey: "", alterProfile, model, system, prompt }) : "";
}
