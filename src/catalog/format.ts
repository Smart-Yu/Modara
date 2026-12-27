export const readable = (n: number) => {
  const i = Math.max(0, Math.min(4, Math.floor(Math.log2(n || 1) / 10)))
  return Number((n / 1024 ** i).toFixed(i > 1 ? 2 : 0)) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][i]
}
