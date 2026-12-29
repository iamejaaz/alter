const gap = 16;

export function jumpToPrompt(el: HTMLElement, step: 1 | -1, loadMore: () => boolean) {
  const find = () => {
    const line = el.getBoundingClientRect().top + gap;
    const rows = [...el.querySelectorAll<HTMLElement>('[data-chat-message="user"]')].map(row => row.getBoundingClientRect().top - line);
    return step < 0 ? rows.filter(top => top < -4).pop() : rows.find(top => top > 4);
  };
  let by = find();
  if ((by === undefined || el.scrollTop + by > el.scrollHeight - el.clientHeight) && loadMore()) by = find();
  el.scrollTo({ top: by !== undefined ? el.scrollTop + by : step < 0 ? 0 : el.scrollHeight, behavior: "instant" });
}
