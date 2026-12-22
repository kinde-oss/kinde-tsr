/** Loads `url` as a new document. Its own module so tests can replace it. */
export const navigateToUrl = (url: string): void => {
  window.location.assign(url);
};
