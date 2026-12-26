const plain = (text: string) => text.toLowerCase().normalize();

export function matchCommands<T extends { cmd: string }>(commands: T[], typed: string, anywhere = true): T[] {
  const query = plain(typed).slice(1);
  const rank = (command: T) => {
    const name = plain(command.cmd).slice(1);
    if (name === query) return 0;
    if (name.startsWith(query)) return 1;
    if (["-", "_", ":", "."].some(mark => name.includes(mark + query))) return 2;
    return anywhere && name.includes(query) ? 3 : 4;
  };
  return commands.map(command => ({ command, at: rank(command) })).filter(found => found.at < 4).sort((a, b) => a.at - b.at).map(found => found.command);
}
