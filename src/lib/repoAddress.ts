export function repoAddress(typed: string) {
  let url = typed.trim().replace(/^git\s+clone\s+/, "").replace(/^(["'])(.*)\1$/, "$2");
  if (/^[a-z0-9][\w.-]*\/[\w.-]+$/i.test(url)) url = `https://github.com/${url}`;
  else if (/^(www\.)?(github|gitlab)\.com\//i.test(url)) url = `https://${url}`;
  const page = url.match(/^https:\/\/(?:www\.)?github\.com\/([^/?#]+)\/([^/?#]+)/i);
  if (page) url = `https://github.com/${page[1]}/${page[2].replace(/\.git$/, "")}.git`;
  const name = url.replace(/[?#].*$/, "").replace(/[\\/]+$/, "").split(/[\\/:]/).pop()?.replace(/\.git$/, "") ?? "";
  return { url, name: /[\\/:]/.test(url) ? name : "" };
}
