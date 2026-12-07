// Upload limits shared by browser selection, server validation and HTTP routes.
// Original file bytes, encoded transport and text length are separate budgets.
const MiB=1024*1024;
export const uploadLimits=Object.freeze({
  imageFileBytes:80*MiB,
  chatImageChars:3600000,
  albumImageChars:4800000,
  avatarChars:700000,
  videoFileBytes:40*MiB,
  binaryFileBytes:40*MiB,
  binaryBase64Chars:4*Math.ceil(40*MiB/3),
  textFileBytes:300000,
  textFileChars:60000,
  bundleBytes:60000000,
  draftBundleBytes:59800000,
  chatRequestBytes:62000000,
  officeRequestBytes:56200000,
  imageRequestBytes:6000000,
  settingsRequestBytes:1500000,
  modeRequestBytes:840000,
  memoryRequestBytes:58000000,
  memoryTextFileBytes:16000000,
  memoryImportChars:4000000,
});
