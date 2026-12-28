const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
config.resolver.resolveRequest = (context, name, platform) => {
  // React Native provides window without a browser's navigator or document.
  if (platform === "android" && name.endsWith("/util/context.js") && /[/\\]@mathjax[/\\]src[/\\]/u.test(context.originModulePath)) {
    return { type: "sourceFile", filePath: require.resolve("./src/androidMathContext.ts") };
  }
  // Resolve MathJax's font alias to the self-contained TeX font, without a dynamic loader.
  const target = name === "#default-font/svg/default.js" ? "@mathjax/mathjax-tex-font/js/svg/default.js" : name;
  return context.resolveRequest(context, target, platform);
};
module.exports = config;
