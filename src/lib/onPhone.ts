import type { Conversation } from "./store";

export const onPhone = (c: Conversation) => !c.panel && !c.side && !c.archived && !c.peer && !c.bridge;
