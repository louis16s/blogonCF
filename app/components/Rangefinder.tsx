// The pupil radius is inversely proportional to the f-number. Adjacent
// edges leave each vertex 40 degrees apart and meet without overlap.
const stops = [1.4, 2, 2.8, 4, 5.6, 8, 11, 16];
function blade(f: number) {
  const radius = 76 * 1.4 / f;
  const x = radius * Math.tan(Math.PI / 9);
  return `M${-x} ${-radius}H${x}L${x + (90 - radius) * Math.tan(2 * Math.PI / 9)} -90H${-x}Z`;
}
const bladeFrames = stops.flatMap(f => [blade(f), blade(f)]).join(";");

// Front elevation, with the top controls seen slightly from above.
export function Rangefinder() {
  return <svg className="intro-camera" viewBox="0 0 800 520" focusable="false">
    <defs>
      <linearGradient id="s3-chrome">
        {["#504f4b","#fffef5","#aaa9a3","#eceae3","#c3c2be","#faf9f4","#96958e","#494946"].map((color,i) =>
          <stop key={i} offset={[0,.04,.11,.32,.7,.94,.98,1][i]} stopColor={color}/>)}
      </linearGradient>
      <linearGradient id="s3-metal" x2=".32" y2="1">
        {["#faf9f2","#898884","#353533","#d6d4c9","#777773"].map((color,i) => <stop key={i} offset={i/4} stopColor={color}/>)}
      </linearGradient>
      <radialGradient id="s3-glass" cx=".36" cy=".28" r=".78">
        <stop stopColor="#aaabbf" stopOpacity=".46"/><stop offset=".45" stopColor="#544069" stopOpacity=".07"/>
        <stop offset=".84" stopColor="#386066" stopOpacity=".24"/><stop offset="1" stopColor="#020303" stopOpacity=".9"/>
      </radialGradient>
      <linearGradient id="s3-steel">
        <stop stopColor="#535356"/><stop offset="1" stopColor="#242426"/>
      </linearGradient>
      <pattern id="s3-hide" width="9" height="7" patternUnits="userSpaceOnUse">
        <rect width="9" height="7" fill="#171717"/><path d="M0 3L3 1l3 2m-2 3 4-2" fill="none" stroke="#353534" strokeWidth=".9"/>
      </pattern>
      <pattern id="s3-mill" width="4" height="5" patternUnits="userSpaceOnUse">
        <path d="M1 0v5" stroke="#161615" strokeWidth="1.6"/>
      </pattern>
      <clipPath id="s3-pupil"><circle r="78"/></clipPath>
      <path id="s3-name" d="M-102 0a102 102 0 0 1 204 0"/>
      <path id="s3-serial" d="M-111 0a111 111 0 0 0 222 0"/>
    </defs>
    <g fill="url(#s3-chrome)" stroke="#474641" strokeWidth="2">
      <g transform="translate(164 101) scale(1 .32)">
        <g className="s3-wind"><path d="M0 -22L147 -22Q166 -20 155 14L0 19Z" strokeWidth="5"/><path d="M94 -18h61v29H94z" fill="#262625"/></g>
      </g>
      <g className="s3-release"><rect x="144" y="70" width="41" height="27" rx="5"/><ellipse cx="164" cy="71" rx="20" ry="5"/><ellipse cx="164" cy="71" rx="6" ry="2" fill="#343330"/></g>
      {[[164,89,75],[272,80,76],[655,88,76]].map(([x,y,w]) => <g key={x}>
        <rect x={x-w/2} y={y} width={w} height="28" rx="5"/><rect x={x-w/2} y={y+3} width={w} height="18" fill="url(#s3-mill)" stroke="none"/>
        <ellipse cx={x} cy={y} rx={w/2} ry="6"/></g>)}
      <rect x="68" y="109" width="664" height="314" rx="36"/>
      <path d="M89 167V115Q89 100 111 100H351L370 86H584L599 100H698Q712 100 712 115V167Z"/>
      <path d="M69 183H731V399H69Z" fill="url(#s3-hide)"/>
      <path d="M80 179H720M84 401H716" stroke="#fdfbf4"/>
      {[69,731].map(x => <circle key={x} cx={x} cy="207" r="11" fill="#222" stroke="url(#s3-metal)" strokeWidth="7"/>)}
      <path d="M181 267L197 337Q180 360 163 337Z"/><circle cx="180" cy="333" r="15"/>
      <circle cx="261" cy="284" r="15"/><circle cx="261" cy="284" r="9" fill="url(#s3-metal)"/>
    </g>
    <text x="124" y="151" fontFamily="Georgia,serif" fontStyle="italic" fontWeight="bold" fontSize="35" fill="#161616">Nikon</text>
    <text x="259" y="149" fontSize="17" fill="#31312f">S3</text>
    {[[316,115,41,35],[469,101,57,54],[536,101,65,54]].map(([x,y,w,h],i)=>
      <g key={x}><rect x={x} y={y} width={w} height={h} rx="3" fill="#141514" stroke="url(#s3-metal)" strokeWidth="5"/>
        <rect x={x+5} y={y+5} width={w-10} height={h-10} fill={i===1?"url(#s3-mill)":"url(#s3-glass)"}/>
      </g>)}
    <g transform="translate(426 290)" textAnchor="middle" fill="#e7e5da" fontFamily="Arial,sans-serif">
      <circle r="159" fill="url(#s3-metal)" stroke="#343432" strokeWidth="2"/>
      <circle r="151" fill="#1a1917" stroke="url(#s3-chrome)" strokeWidth="9"/>
      <g className="s3-focus">
        <circle r="139" fill="none" stroke="#cac8bf" strokeWidth="15" strokeDasharray="2 2"/>
        <path d="M-6 -146h12l-6 12Z" fill="#bb472b"/>
      </g>
      <circle r="129" fill="#141413" stroke="url(#s3-metal)" strokeWidth="8"/>
      <g className="s3-ring" letterSpacing="2" fontSize="13">
        <text><textPath href="#s3-name" startOffset="50%">NIKKOR · S  1:1.4  f=50mm</textPath></text>
        <text><textPath href="#s3-serial" startOffset="50%">NIPPON KOGAKU JAPAN</textPath></text>
      </g>
      <circle r="91" fill="#090909" stroke="#353431" strokeWidth="2"/>
      <circle r="83" fill="#050505" stroke="#2b2b2a" strokeWidth="2"/>
      <g clipPath="url(#s3-pupil)">
        {Array.from({length:9},(_,i)=><g key={i} transform={`rotate(${i*40})`}>
          <path className="s3-blade" d={blade(1.4)} fill="url(#s3-steel)" stroke="#161619" strokeWidth="1.1">
            <animate attributeName="d" dur="5.6s" fill="freeze" values={bladeFrames}
              keyTimes="0;.29;.33;.34;.37;.38;.41;.42;.45;.46;.49;.50;.53;.54;.57;1"/>
          </path>
        </g>)}
        <circle r="78" fill="url(#s3-glass)"/>
        <path d="M-59 -30Q-33 -72 16 -55Q-25 -52 -44 -24Z" fill="#fff" opacity=".21"/>
        <circle cx="-30" cy="-37" r="6" fill="#fff" opacity=".4"/>
      </g>
    </g>
  </svg>;
}
