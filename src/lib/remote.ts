import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface RemotePhone { id: string; name: string; connected: boolean; seenAt: number; pairedAt: number }
export type Pairing =
  | { stage: "waiting" | "talking" }
  | { stage: "code"; qr: string[]; until: number }
  | { stage: "number"; name: string; until: number }
  | { stage: "checking" | "done"; name: string }
  | { stage: "failed"; code: string };
export interface RemoteState {
  broken?: string;
  file?: string;
  on?: boolean;
  phones: RemotePhone[];
  awake?: boolean;
  relays?: string[];
  ownRelays?: boolean;
  offline?: boolean;
  connecting?: boolean;
  pairing?: Pairing | null;
  app: { url: string; qr: string[] };
}

export function useRemote() {
  const [remote, setRemote] = useState<RemoteState | null>(null);
  useEffect(() => {
    let gone = false;
    let turn = 0;
    const load = () => {
      const mine = ++turn;
      void invoke<RemoteState | null>("remote_state").then(state => { if (!gone && mine === turn) setRemote(state ?? null); }).catch(() => {});
    };
    const stop = listen("alter://remote", load).catch(() => () => {});
    void stop.then(load);
    return () => {
      gone = true;
      void stop.then(end => end());
    };
  }, []);
  return remote;
}
