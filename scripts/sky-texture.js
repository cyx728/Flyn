// The responsive poster and the animated sky use the same full-size plate.
// Rotate or retry with a fresh request only if the poster cannot supply it.
export async function takeSkyBitmap(url) {
  if(typeof createImageBitmap!=="function") return null;
  const poster=typeof document!=="undefined" && document.querySelector("#intro picture.art img");
  // WebGL ignores UNPACK_FLIP_Y_WEBGL for ImageBitmap.
  const options={imageOrientation:"flipY"};
  if(poster) {
    try {
      await poster.decode();
      if(poster.currentSrc===url) return await createImageBitmap(poster,options);
    } catch {
      // The viewport may have changed while the original was decoding.
    }
  }
  try {
    const response=await fetch(url);
    if(response.ok) return await createImageBitmap(await response.blob(),options);
  } catch {
    // The caller can still use an HTML image on older browsers.
  }
  return null;
}
