import { useRef, useState } from 'react';
import { centeredPortrait, portraitRect, type PortraitCrop, type PortraitDraft } from '../../shared/companion-portrait';

export function BotPortraitCrop({ draft, zh, disabled, onCrop }: {
  draft: PortraitDraft; zh: boolean; disabled?: boolean; onCrop(crop: PortraitCrop): void;
}) {
  const [size, setSize] = useState({ width:1, height:1 });
  const drag = useRef<{ id:number; x:number; y:number; crop:PortraitCrop }>(undefined);
  const crop = draft.crop, rect = portraitRect(size.width, size.height, crop);
  const travelX = size.width - rect.width, travelY = size.height - rect.height;
  const bounded = (n:number) => Math.max(0, Math.min(1, n));
  return <fieldset className="bot-portrait-crop" disabled={disabled}>
    <legend>{zh ? '头像取景' : 'Frame portrait'}</legend>
    <div className="bot-portrait-frame" aria-label={zh ? '圆形头像预览' : 'Circular portrait preview'}
      onPointerDown={e => {
        if (disabled || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id:e.pointerId, x:e.clientX, y:e.clientY, crop };
      }}
      onPointerMove={e => {
        const start = drag.current;
        if (!start || start.id !== e.pointerId || disabled) return;
        const pixels = rect.width / e.currentTarget.getBoundingClientRect().width;
        onCrop({ zoom:start.crop.zoom, x:travelX ? bounded(start.crop.x - (e.clientX-start.x)*pixels/travelX) : start.crop.x,
          y:travelY ? bounded(start.crop.y - (e.clientY-start.y)*pixels/travelY) : start.crop.y });
      }}
      onLostPointerCapture={() => { drag.current = undefined; }}>
      <img src={draft.source} alt="" draggable={false} onLoad={e => setSize({width:e.currentTarget.naturalWidth,height:e.currentTarget.naturalHeight})}
        style={{width:size.width/rect.width*100+'%', height:size.height/rect.height*100+'%', left:-rect.left/rect.width*100+'%', top:-rect.top/rect.height*100+'%'}} />
    </div>
    <div className="bot-portrait-sliders">
      <label>{zh ? '缩放' : 'Zoom'}<input type="range" min={1} max={8} step={0.05} value={crop.zoom} onChange={e => onCrop({...crop, zoom:e.target.valueAsNumber})} /><output>{Number(crop.zoom.toFixed(2))}×</output></label>
      {(['x','y'] as const).map(axis => <label key={axis}>{axis === 'x' ? zh ? '水平位置' : 'Horizontal' : zh ? '垂直位置' : 'Vertical'}
        <input type="range" min={0} max={1} step={0.01} disabled={axis === 'x' ? !travelX : !travelY} value={crop[axis]} onChange={e => onCrop({...crop,[axis]:e.target.valueAsNumber})} /></label>)}
      <button type="button" onClick={() => onCrop(centeredPortrait)}>{zh ? '恢复居中' : 'Center and reset zoom'}</button>
    </div>
  </fieldset>;
}
