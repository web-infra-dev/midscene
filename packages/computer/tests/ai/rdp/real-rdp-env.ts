function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for live RDP tests`);
  return value;
}
export const realRdpEnv = {
  host: required('MIDSCENE_RDP_REAL_HOST'),
  port: Number(process.env.MIDSCENE_RDP_REAL_PORT || '3389'),
  username: required('MIDSCENE_RDP_REAL_USERNAME'),
  password: required('MIDSCENE_RDP_REAL_PASSWORD'),
  ignoreCertificate: process.env.MIDSCENE_RDP_REAL_IGNORE_CERTIFICATE !== '0',
};
