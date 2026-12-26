import * as T from "../assets/vendor/three/three.module.min.js";
import { loadPhoto } from "./photo-layers.js?v=ac4980e6c2ee";

// Decode before the first WebGL upload. Bitmap textures require the Y flip
// during decode, since WebGL ignores UNPACK_FLIP_Y_WEBGL for ImageBitmap.
export async function photoTexture(url) {
  if(typeof createImageBitmap==="function" && location.protocol!=="file:") {
    try {
      const bitmap=await createImageBitmap(await loadPhoto(url),{imageOrientation:"flipY",colorSpaceConversion:"none"});
      const texture=new T.Texture(bitmap);
      texture.flipY=false;
      texture.needsUpdate=true;
      texture.addEventListener("dispose",()=>bitmap.close());
      return texture;
    } catch {
      // Fall through to the browser image decoder on older devices.
    }
  }
  const texture=await new T.TextureLoader().loadAsync(url);
  await texture.image.decode();
  return texture;
}
