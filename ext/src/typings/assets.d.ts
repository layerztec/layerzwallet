// Webpack turns an imported image into its URL (`asset/resource` in webpack.config.js).
declare module '*.png' {
  const src: string;
  export default src;
}

declare module '*.svg' {
  const src: string;
  export default src;
}
