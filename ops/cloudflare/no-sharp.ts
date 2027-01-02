// T241: api/share.ts can draw a picture with sharp, which does not run on
// Cloudflare. The Worker never asks it to: the API draws. This stands in for
// the library in the bundle.
export default function sharp():never{throw Error('The API draws the pictures');}
