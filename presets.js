export const PRESETS = [
  {
    id: 'material',
    name: 'Material Drop',
    template:
      "Rebuild the whole scene as {material}, lit by {light}, with {intensity} stylization. Keep the person's pose, face and the camera framing the same.",
    vars: [
      {
        name: 'material',
        source: 'kick',
        sensitivity: 0.55,
        window: 400,
        hold: 200,
        options: [
          'glossy LEGO bricks',
          'a hand-knitted wool diorama',
          'a paper-cut pop-up book',
          'liquid chrome',
          'a stained-glass cathedral window',
          'a stop-motion claymation set',
          'translucent gummy candy',
          'blue-and-white Delft porcelain',
        ],
      },
      {
        name: 'light',
        source: 'beat',
        every: 4,
        options: [
          'warm golden-hour sun',
          'a punchy magenta and cyan club spotlight',
          'soft overcast daylight',
          'a single hard theatre spotlight',
        ],
      },
      { name: 'intensity', source: 'volume', smooth: 500, hold: 400, lo: 0.1, hi: 0.9, options: ['subtle', 'noticeable', 'bold', 'total'] },
    ],
  },
  {
    id: 'hex',
    name: 'Hex Pulse',
    template:
      "Change the person's clothing to exact {ink} and turn the background into a seamless studio backdrop in exact {backdrop}, lit with {flash}. Keep the face, pose and camera the same.",
    vars: [
      { name: 'ink', source: 'beat', every: 1, options: ['#FF4F1F', '#C6FF3D', '#1F3BFF', '#FF5FB8', '#FFC12E', '#00C2A8'] },
      { name: 'backdrop', source: 'beat', every: 2, offset: 1, options: ['#1F3BFF', '#FF5FB8', '#F3F0E8', '#111111', '#FFC12E'] },
      { name: 'flash', source: 'pulse', lo: 0.2, options: ['soft even light', 'a crisp rim light', 'a hard white strobe flash'] },
    ],
  },
  {
    id: 'worlds',
    name: 'World Tour',
    template: 'Transform the surroundings into {world}, {hour}. Keep the person, their pose and the camera the same.',
    vars: [
      {
        name: 'world',
        source: 'beat',
        every: 2,
        shuffle: true,
        options: [
          'an underwater coral reef with drifting jellyfish',
          'a rain-soaked neon alley in Tokyo',
          'a field of giant sunflowers',
          'the surface of the moon',
          'the inside of a snow globe',
          'a Renaissance fresco ceiling',
          'pink salt flats under a vast sky',
          'a greenhouse overgrown with orchids',
        ],
      },
      {
        name: 'hour',
        source: 'time',
        options: ['at pale misty dawn', 'in bright midday sun', 'at fiery golden hour', 'at deep blue night under a thunderstorm'],
      },
    ],
  },
  {
    id: 'ink',
    name: 'Ink & Paper',
    template: 'Redraw the whole frame as {medium}, with {line}. Keep the pose and the camera framing.',
    vars: [
      {
        name: 'medium',
        source: 'beat',
        every: 2,
        options: [
          'a 1990s anime cel with flat colors',
          'a two-color risograph print',
          'a Japanese woodblock print',
          'a charcoal sketch on toothy paper',
          'a loose watercolor wash',
          'a Bauhaus paper collage',
        ],
      },
      { name: 'line', source: 'bass', smooth: 400, hold: 500, options: ['loose, minimal strokes', 'confident ink linework', 'dense, frenetic hatching'] },
    ],
  },
]
