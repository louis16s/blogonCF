import { INTRO_DURATION_MS } from "./introState";

// The pupil radius is inversely proportional to the f-number. Adjacent
// edges leave each vertex 40 degrees apart and meet without overlap.
const stops = [1.4, 2, 2.8, 4, 5.6, 8, 11, 16];
function blade(f: number) {
  const radius = 76 * 1.4 / f;
  const x = radius * Math.tan(Math.PI / 9);
  return `M${-x} ${-radius}Q0 ${-radius + Math.min(1.25, x * .12)} ${x} ${-radius}L${x + (90 - radius) * Math.tan(2 * Math.PI / 9)} -90H${-x}Z`;
}
// Hold briefly at each detent. The visual spacing is approximate, but every
// engraved f-number aligns with the white index at its corresponding opening.
const stopAngle = 13;
const frames = stops.flatMap((f, i) => [{ f, i }, { f, i }]);
const apertureTiming = {
  dur: `${INTRO_DURATION_MS}ms`,
  keyTimes: "0;.27;.30;.31;.34;.35;.38;.39;.42;.43;.46;.47;.50;.51;.54;1",
  fill: "freeze" as const,
};
const bladeFrames = frames.map(({ f }) => blade(f)).join(";");
const ringFrames = frames.map(({ i }) => String(-i * stopAngle)).join(";");

// Native coordinates of the 1536 × 1024 body, centered on the front element.
export function Rangefinder({ texture }: { texture: string }) {
  return <svg className="intro-camera" viewBox="-192 -128 1920 1280" focusable="false">
    <defs>
      <image id="s3-body" href={texture} width="1536" height="1024" />
      <linearGradient id="s3-chrome" x2="0" y2="1">
        <stop stopColor="#474449"/><stop offset=".18" stopColor="#f9f6f3"/>
        <stop offset=".45" stopColor="#aaa6a4"/><stop offset=".82" stopColor="#696564"/>
        <stop offset="1" stopColor="#252326"/>
      </linearGradient>
      <clipPath id="s3-chassis"><use href="#s3-silver"/></clipPath>
      <path id="s3-silver" d="M163 240H735L790 165H1370V365H1100L1060 310H635L557 378H163Z M100 901H1430V952H100Z M505 239H624V333H505Z M1065 192H1340V360H1065Z" clipRule="evenodd"/>
      <linearGradient id="s3-glint">
        <stop stopColor="white" stopOpacity="0"/><stop offset=".5" stopColor="#fff7dc" stopOpacity=".23"/><stop offset="1" stopColor="white" stopOpacity="0"/>
      </linearGradient>
      <radialGradient id="s3-coating">
        <stop stopColor="#d4bdff" stopOpacity=".29"/><stop offset="1" stopColor="#896edf" stopOpacity="0"/>
      </radialGradient>
      <pattern id="s3-grain" width="4" height="3" patternUnits="userSpaceOnUse">
        <path d="M0 1H4" stroke="#c2bfd0" strokeOpacity=".09" strokeWidth=".6"/>
      </pattern>
      <linearGradient id="s3-steel" x2=".65" y2="1">
        <stop stopColor="#16141a"/><stop offset=".4" stopColor="#48454b"/>
        <stop offset=".78" stopColor="#25252a"/><stop offset="1" stopColor="#101115"/>
      </linearGradient>
      <radialGradient id="s3-depth">
        <stop offset=".44" stopColor="#06040b" stopOpacity="0"/>
        <stop offset="1" stopColor="#06040b" stopOpacity=".95"/>
      </radialGradient>
      <clipPath id="s3-base">
        <path d="M0 0H394V105H470V0H1536V1024H0Z"/>
      </clipPath>
      <clipPath id="s3-button"><path d="M401 78H463V105H401Z"/></clipPath>
      <clipPath id="s3-wheel"><path d="M345 219V204Q405 181 468 204V219Z"/></clipPath>
      <clipPath id="s3-teeth"><path d="M352 208Q407 179 461 208V214Q406 195 352 214Z"/></clipPath>
      <clipPath id="s3-rail"><rect x="344" y="194" width="125" height="25"/></clipPath>
      <linearGradient id="s3-polish">
        {["#373536","#b4afab","#faf9f7","#706e6c","#343130","#ceccc9","#76716e"].map((color, i) =>
          <stop key={i} offset={i / 6} stopColor={color}/>)}
      </linearGradient>
      <clipPath id="s3-bezel">
        <path clipRule="evenodd" d="M-222 0a222 222 0 1 0 444 0a222 222 0 1 0 -444 0M-191 0a191 191 0 1 0 382 0a191 191 0 1 0 -382 0"/>
      </clipPath>
      <clipPath id="s3-pupil"><circle r="78"/></clipPath>
    </defs>
    <g transform="translate(234 145) scale(1 .16)">
      <g className="s3-wind">
        <path d="M0 -49L312 -66Q333 -65 333 -14V39L0 49Z" fill="url(#s3-chrome)" stroke="#4c4846" strokeWidth="3"/>
        <path d="M231 -65H323Q339 -65 339 -22V39H231Z" fill="url(#s3-chrome)" stroke="#686466" strokeWidth="4"/>
      </g>
    </g>
    <use href="#s3-body" clipPath="url(#s3-base)"/>
    <g clipPath="url(#s3-chassis)" opacity=".75">
      <rect className="s3-glint" x="-600" y="120" width="540" height="850" fill="url(#s3-glint)"/>
    </g>
    <TopControls />
    <g transform="translate(841 611)">
      {/* The S3 internal bayonet turns the 50mm lens as one assembly.
          Keep the body mount and studio reflections in camera coordinates. */}
      <g className="s3-focus">
        <g clipPath="url(#s3-bezel)">
          <use href="#s3-body" x="-841" y="-611"/>
        </g>
        <g className="s3-ring">
          <animateTransform attributeName="transform" type="rotate" values={ringFrames} {...apertureTiming}/>
          <circle r="234" fill="none" stroke="#171515" strokeWidth="17"/>
          <circle r="240" fill="none" stroke="#726d66" strokeWidth="3" strokeDasharray="1 4"/>
          {stops.map((f, i) => <text key={f} transform={`rotate(${i * stopAngle - 28}) translate(0 -233) rotate(180)`}
            textAnchor="middle" y="4.5" fontSize="13" fontFamily="Arial, sans-serif" fontWeight="600" fill="#efe6d5">{f}</text>)}
        </g>
        <circle transform="rotate(-28)" cy="-222" r="3.6" fill="#fffbef"/>
        <g transform="scale(1.99)" clipPath="url(#s3-pupil)" style={{ mixBlendMode: "screen" }}>
          <defs>
            <path id="s3-leaf" d={blade(1.4)}>
              <animate attributeName="d" values={bladeFrames} {...apertureTiming}/>
            </path>
          </defs>
          {Array.from({length:9},(_,i)=><g key={i} transform={`rotate(${i*40})`}>
            <use className="s3-blade" href="#s3-leaf" fill="url(#s3-steel)" stroke="#161619" strokeWidth="1.1"/>
            <use href="#s3-leaf" fill="url(#s3-grain)"/>
          </g>)}
          <circle r="78" fill="url(#s3-depth)"/>
        </g>
      </g>
      <g className="s3-reflection" transform="rotate(-42)">
        <ellipse cx="0" cy="-145" rx="84" ry="23" fill="url(#s3-coating)"/>
        <ellipse cx="0" cy="151" rx="67" ry="12" fill="url(#s3-glint)" opacity=".35"/>
      </g>
    </g>
  </svg>;
}

// S3 2000 manual pp. 4–5. Only the plunger travels inside the A/R collar.
// Dial markings are foreshortened to the same elevation as the chrome plate.
function TopControls() {
  return <>
    <g transform="translate(233 83) scale(1 .145)">
      <ellipse rx="85" ry="80" fill="url(#s3-polish)" stroke="#565453" strokeWidth="3"/>
      <circle className="s3-counter" r="70" fill="#c8c5c0" stroke="#393736" strokeWidth="6" strokeDasharray="1.9 8.57"/>
      <path d="M-28 -23H28V23H-28Z" fill="#292725" stroke="#eeeae6" strokeWidth="2"/>
      <clipPath id="s3-count-window"><rect x="-26" y="-22" width="52" height="44"/></clipPath>
      <g clipPath="url(#s3-count-window)" fill="#fff" fontSize="37" fontWeight="600" textAnchor="middle">
        <g className="s3-count">
          <text y="13">1</text>
          <text y="57">2</text>
        </g>
      </g>
      <path d="M-11 81L0 59L11 81Z" fill="#922319"/>
    </g>
    <g clipPath="url(#s3-button)">
      <g className="s3-release">
        <rect x="401" y="86" width="62" height="24" fill="url(#s3-polish)"/>
        <ellipse cx="432" cy="86" rx="28" ry="4" fill="url(#s3-polish)" stroke="#5a5450"/>
        <ellipse cx="432" cy="86" rx="8" ry="2.4" fill="#191819"/>
      </g>
    </g>
    <ellipse className="s3-collar-edge" cx="432" cy="105" rx="32" ry="1.5" fill="#4c4845"/>
    <path d="M493 105V92L501 89L506 93V113H498Z" fill="url(#s3-polish)" stroke="#4d4847"/>
    <g transform="translate(615 92) scale(1 .155)">
      <circle r="93" fill="url(#s3-polish)" stroke="#4d4946" strokeWidth="3"/>
      <circle r="85" fill="#201e1d" stroke="#d3cfca" strokeWidth="3"/>
      {["T","B","1","2","4","8","15","30","60","125","250","500","1000"].map((speed,i) =>
        <text key={speed} transform={`rotate(${(8-i)*360/13 + 90})`} y="-55" textAnchor="middle"
          fontFamily="Arial,sans-serif" fontSize="14" fontWeight="bold" fill={speed==="60"?"#ed7051":"#fffaf0"}>{speed}</text>)}
      <circle r="33" fill="url(#s3-polish)" stroke="#111" strokeWidth="5"/>
      <circle r="21" fill="#262526"/>
    </g>
    <path d="M698 135L706 131V139Z" fill="#2d2927"/>
    <path d="M523 137H706" stroke="#30302f" strokeWidth="3"/>
    <rect x="597" y="137" width="32" height="13" rx="4" fill="#272421" stroke="#d8d4cf" strokeWidth="2"/>
    <text x="613" y="147" fontSize="10" textAnchor="middle" fill="#fff">FX</text>
    <g clipPath="url(#s3-rail)"><use href="#s3-body" x="-135"/></g>
    <g transform="translate(-58 0)">
      <g clipPath="url(#s3-wheel)"><use href="#s3-body"/></g>
      <g clipPath="url(#s3-teeth)">
        <path className="s3-gear" d="M300 220Q407 182 512 220" fill="none" stroke="#474440" strokeWidth="16" strokeDasharray="3 6"/>
      </g>
      <path className="s3-lock" d="M465 218V199L476 196H489V218Z" fill="url(#s3-polish)" stroke="#514d4b" strokeWidth="2"/>
    </g>
  </>;
}
