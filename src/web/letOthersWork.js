// long loops block the whole website, this lets other requests go first for a moment
export function letOthersWork() {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}
