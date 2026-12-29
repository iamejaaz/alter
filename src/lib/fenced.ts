export const fenced = (label: string, body: string) => {
  const tag = `${label}-${crypto.randomUUID().slice(0, 8)}`;
  return `<${tag}>\n${body}\n</${tag}>`;
};
