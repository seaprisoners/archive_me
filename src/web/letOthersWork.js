export function letOthersWork() {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}
