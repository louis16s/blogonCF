// The pupil radius is inversely proportional to the f-number. Adjacent
// edges leave each vertex 40 degrees apart and meet without overlap.
const stops = [1.4, 2, 2.8, 4, 5.6, 8, 11, 16];
function blade(f: number) {
  const radius = 76 * 1.4 / f;
  const x = radius * Math.tan(Math.PI / 9);
  return `M${-x} ${-radius}H${x}L${x + (90 - radius) * Math.tan(2 * Math.PI / 9)} -90H${-x}Z`;
}
const bladeFrames = stops.flatMap(f => [blade(f), blade(f)]).join(";");

// All parts share the native 1536 × 1024 coordinates of the chrome body.
// The glass stays fixed as the engraved bezel and focus collar turn around it.
export function Rangefinder() {
  return <svg className="intro-camera" viewBox="-192 -128 1920 1280" focusable="false">
    <defs>
      <image id="s3-body" href="/s3-chrome.webp" width="1536" height="1024" />
      <linearGradient id="s3-chrome" x2="0" y2="1">
        <stop stopColor="#474449"/><stop offset=".18" stopColor="#f9f6f3"/>
        <stop offset=".45" stopColor="#aaa6a4"/><stop offset=".82" stopColor="#696564"/>
        <stop offset="1" stopColor="#252326"/>
      </linearGradient>
      <linearGradient id="s3-steel" x2=".65" y2="1">
        <stop stopColor="#16141a"/><stop offset=".4" stopColor="#48454b"/>
        <stop offset=".78" stopColor="#25252a"/><stop offset="1" stopColor="#101115"/>
      </linearGradient>
      <radialGradient id="s3-depth">
        <stop offset=".44" stopColor="#06040b" stopOpacity="0"/>
        <stop offset="1" stopColor="#06040b" stopOpacity=".95"/>
      </radialGradient>
      <clipPath id="s3-base">
        <path d="M0 0H358V133H510V0H1536V1024H0Z"/>
      </clipPath>
      <clipPath id="s3-button"><path d="M358 60H510V133H358Z"/></clipPath>
      <clipPath id="s3-bezel">
        <path clipRule="evenodd" d="M-222 0a222 222 0 1 0 444 0a222 222 0 1 0 -444 0M-191 0a191 191 0 1 0 382 0a191 191 0 1 0 -382 0"/>
      </clipPath>
      <clipPath id="s3-collar">
        <path clipRule="evenodd" d="M-253 0a253 253 0 1 0 506 0a253 253 0 1 0 -506 0M-243 0a243 243 0 1 0 486 0a243 243 0 1 0 -486 0"/>
      </clipPath>
      <clipPath id="s3-pupil"><circle r="78"/></clipPath>
    </defs>
    <g transform="translate(234 126) scale(1 .34)">
      <g className="s3-wind">
        <path d="M0 -25L283 -38Q305 -37 305 -14V19L0 26Z" fill="url(#s3-chrome)" stroke="#4c4846" strokeWidth="3"/>
        <path d="M209 -38H300Q311 -38 311 -22V18H209Z" fill="#211f20" stroke="#686466" strokeWidth="4"/>
      </g>
    </g>
    <use href="#s3-body" clipPath="url(#s3-base)"/>
    <g clipPath="url(#s3-button)">
      <use href="#s3-body" className="s3-release"/>
    </g>
    <g transform="translate(841 611)">
      <g className="s3-focus" clipPath="url(#s3-collar)">
        <use href="#s3-body" x="-841" y="-611"/>
      </g>
      <g className="s3-ring" clipPath="url(#s3-bezel)">
        <use href="#s3-body" x="-841" y="-611"/>
      </g>
      <g transform="scale(1.99)" clipPath="url(#s3-pupil)" style={{ mixBlendMode: "screen" }}>
        {Array.from({length:9},(_,i)=><g key={i} transform={`rotate(${i*40})`}>
          <path className="s3-blade" d={blade(1.4)} fill="url(#s3-steel)" stroke="#161619" strokeWidth="1.1">
            <animate attributeName="d" dur="5.6s" fill="freeze" values={bladeFrames}
              keyTimes="0;.29;.33;.34;.37;.38;.41;.42;.45;.46;.49;.50;.53;.54;.57;1"/>
          </path>
        </g>)}
        <circle r="78" fill="url(#s3-depth)"/>
      </g>
    </g>
  </svg>;
}
