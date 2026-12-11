export async function portraitFromFile(file: File, zh: boolean): Promise<string> {
  if (file.size > 32 * 1024 ** 2) throw Error(zh ? '请选择 32 MB 以内的图片。' : 'Choose an image under 32 MB.');
  const image = await createImageBitmap(file);
  try {
    const ratio = Math.min(1, 1600 / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * ratio));
    canvas.height = Math.max(1, Math.round(image.height * ratio));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw Error(zh ? '无法读取图片。' : 'Could not read the image.');
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/webp', 0.94);
  } finally { image.close(); }
}
