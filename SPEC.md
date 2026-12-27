# The printed wave, version 1

This document describes the drawing completely, so that anyone can write a reader
for it in any language, even if the code in this repository no longer runs. When
the text and the code disagree, the code in `src/` is right, and
`test/golden.json` holds waves that every reader must understand.

A wave on paper can't be updated. For that reason version 1 never changes: new
ideas get a new `kind` number (see [The header](#the-header)) or a new drawing.

Numbers are integers unless noted, `>>` and `<<` are bit shifts, `^` is
exclusive or, and `0x` marks hexadecimal. Bytes are written from the most
significant bit to the least.

## The drawing

The drawing is a grid of square dots, each one either ink (1) or paper (0). It has
`bars` vertical bars, each 5 dots wide with 1 dot of space after it, so bar `b`
takes columns `6b` to `6b + 4` and the grid is `6 × bars − 1` columns wide. Rows are
counted from the middle one, `r = 0`, from `−half` at the top to `half` at the
bottom, which makes `2 × half + 1` rows. At least 4 dots of white surround it.

These are the sizes in use. A reader has to try all of them, because the size isn't
written anywhere; the proportions and the guide rows tell which one it is.

| Size | bars | half | Dot on paper | Drawing with its margin |
| ---- | ---- | ---- | ------------ | ----------------------- |
| 1    | 42   | 50   | 0.4 mm       | 104 × 44 mm             |
| 2    | 56   | 56   | 0.4 mm       | 137 × 48 mm             |
| 3    | 66   | 75   | 0.4 mm       | 161 × 64 mm             |
| 4    | 88   | 135  | 0.3 mm       | 161 × 84 mm             |

### Targets

Each corner of the grid holds a round target, 14 dots across, that touches the two
nearest edges, so its center is 7 dots from each of them. A target is ink up to a
distance of 3 dots from its center, paper from 3 to 5, and ink again from 5 to 7. A
straight line through the center therefore crosses ink, paper, ink, paper and ink
in the proportion 1 : 1 : 3 : 1 : 1.

### Height of the bars

Each bar has a level from 0 to 15, taken from the loudness of the recording, and
its half height in dots is

```
height(b) = round(4 + level(b) / 15 × (tallest(b) − 4))
tallest(b) = half − 16   when 6 × min(b, bars − 1 − b) < 16   (clear of the targets)
             half        otherwise
```

where `round` takes halves upwards. A bar covers the rows from `−height` to
`height`.

### What each row holds

- Rows `−3` and `3` are the **guide rows**, a pattern known in advance.
- Rows `−2` to `2` hold the **header**.
- All other rows of each bar hold the **data**. In the first and last rows of a bar
  only the 3 dots in the middle are used, which rounds its tips.

## The random sequence

The guide pattern and the scrambling use the same generator, a 32-bit xorshift. It
starts at `x = seed`, and each step does

```
x ^= x << 13;  x ^= x >>> 17;  x ^= x << 5     (>>> fills with zeros)
bit = (x >>> 9) & 1
```

**Guide pattern:** the first 1000 bits with seed 77. Dot `i` (0 to 4) of bar `b`
holds bit `(100 × line + b) × 5 + i`, where `line` is 0 for row `−3` and 1 for
row `3`.

**Scrambling:** the bits of the header are combined by exclusive or with the sequence
of seed 11, and those of the data with the sequence of seed 23, each starting over
at its first dot. Dots left over at the end hold the sequence alone, as if the bit
were 0.

## Error correction

Both the header and the data use Reed-Solomon over GF(256), with the polynomial
`0x11d` and the generator 2. The generator polynomial of a word with `check`
correction bytes has the roots `2^0, 2^1, …, 2^(check − 1)`. A word is its data
followed by the correction bytes, highest power first, exactly as in QR codes.

## The header

The header dots are taken row by row from `−2` to `2`, and in each row from left to
right, skipping the spaces between bars. The word has
`min(255, floor(25 × bars / 8))` bytes, and its data are the first
`5 + ceil(bars / 2)`:

| Byte   | Holds                                                              |
| ------ | ------------------------------------------------------------------ |
| 0      | `kind`, what the data are                                          |
| 1, 2   | how many bytes of data there are, high byte first                  |
| 3, 4   | their CRC-16 (polynomial `0x1021`, starting at `0xffff`), likewise |
| 5 on   | the level of each bar, two per byte, the even one in the high half |

| kind | The data are                                     |
| ---- | ------------------------------------------------ |
| 1    | speech, in the [format below](#speech-kind-1)    |
| 2    | [Opus packets](#opus-kind-2)                     |

Other numbers are free. Whoever creates a new kind should add it to this table.

## The data

The levels in the header give the height of every bar and thus the place of every
data dot. They are taken bar by bar from left to right, in each bar from the top
row to the bottom one, and in each row from left to right.

With `room = floor(dots / 8)` bytes, the data are split into
`count = ceil(room / 255)` words. Word `i`, from 0, has

```
size  = floor((room + i) / count)
check = 2 × round(size × 0.25 / 2)      (round takes halves upwards)
```

so it carries `size − check` bytes of data. The words are filled in order, with zeros
after the end of the data. On paper they are interleaved: byte 0 of every word, then
byte 1 of every word, and so on, skipping the words that have already ended.

## Speech (kind 1)

Speech is stored as a picture of its tones over time, and the voice is made again
from that picture. Its rate is 16 000 samples per second, in frames of 320 samples
(20 ms).

| Byte | Holds                                                                  |
| ---- | ---------------------------------------------------------------------- |
| 0, 1 | `count`, the number of frames, high byte first                         |
| 2    | `code`, the precision: `step = 0.06 × 1.02^code`                       |
| 3    | the loudest level: `peak = byte / 20 − 8`, as log10 of a power         |
| 4 on | everything else, through the arithmetic decoder; past the end read zeros |

### Arithmetic decoder

It is a binary range decoder that learns as it goes. Every *context* is a number with
two counters, `no` and `yes`, both starting at 0.5. It begins with
`range = 0xffffffff` and `code` holding the first 4 bytes, and each bit is read so:

```
p = round(4096 × no / (no + yes)), limited to 32 … 4064
bound = (range >>> 12) × p
if code >= bound:  bit = 1, code −= bound, range −= bound
else:              bit = 0, range = bound
add 1 to the counter of that bit; if no + yes > 60, halve both
while range < 2^24:  range = range × 256, code = code × 256 + next byte
```

A **signed integer** in context `c` uses the bit contexts from `32c`: first
`32c`, where 0 means that the value is zero, then `32c + 1`, where 1 means negative,
and then the size, which starts at `n = 1` and grows by one for each 1 read in
context `32c + 2 + min(n, 20)`, until a 0.

### Pitch

There is one entry for every 2 frames, `ceil(count / 2)` in all. `was` is the voicing
of the entry before (0 at first), `last` starts at 64 and `slope` at 0.

1. Read a bit in context 1, or 2 when `was > 0`. If it is 0, the entry is unvoiced
   and its voicing is 0.
2. Otherwise read a bit in context `3 + was`. If it is 0, the voicing is 1. If it is
   1, read another in context `8 + was`, and the voicing is 2 plus that bit.
3. In a voiced entry, read the integer `delta`, in context 14 when `was = 0` and in
   context `11 + sign(slope)` otherwise. Then `slope` becomes `delta` (0 when
   `was = 0`), `last` grows by `delta`, and the pitch is
   `70 × (500 / 70)^(last / 127)` Hz.

An unvoiced entry leaves `last` and `slope` alone. Voicing 1, 2 or 3 means that the
voice has harmonics up to about 1200, 3000 or 5500 Hz, and breath above that.

### Picture

The picture has 24 bands, whose centers are evenly spaced in mel from 80 to 7600 Hz
(`mel = 2595 × log10(1 + f / 700)`). It comes in `ceil(count / 16)` blocks of 16
frames, and each block holds 16 × 24 levels, for `t` from 0 to 15 and, inside it, `k`
from 0 to 23. Each level is an integer read in context `20 + 5 × zone + near`:

```
zone = min(5, floor(log2(1 + k + 1.5 t)))
near = min(4, 2|L(t, k−1)| + 2|L(t−1, k)| + |L(t−1, k−1)| + |L(t, k−2)|)
```

Levels outside the block count as 0. The level at `t = 0, k = 0` is read in context
60 instead, and is added to the one in the same place of the block before.

The value of each coefficient is `level × step × (1 + 0.09 k + 0.13 t)`, and an
orthonormal inverse DCT over `k` (24 points) and `t` (16 points) gives the picture:
the log10 of the power in each band and frame, relative to `peak`, down to −4.

### Making the voice

Up to here every reader must get the same integers. From here on there is room for
taste, since any vocoder that follows the picture and the pitch will say the same
words. `decodeVoice` in `src/voice.ts` adds one sine per harmonic, with minimum phase,
to noise shaped by the same picture. It also multiplies the coefficients with
`k > 1` by 1.12, to give back some of the relief lost in compression.

## Opus (kind 2)

The data are the packets of a mono Opus stream, 60 ms each, one after the other. Each
is preceded by its length, in one byte when it is less than 128, or else in two, high
byte first and with the highest bit set. The stream skips its first 312 samples at
48 kHz. `toOgg` puts the packets back in an ordinary Ogg file.

## Reading a photo

This part is advice, since any method that finds the dots will do. `src/read.ts`:

1. separates ink from paper by comparing each pixel with its surroundings;
2. looks for the targets, tolerating damaged ones and even a missing one;
3. works out the perspective from the four centers, for each size and for the
   drawing upright and upside down;
4. follows the guide rows bar by bar, to cancel the curve of the page;
5. reads the header, places the data dots and undoes the blur between neighbours;
6. tells Reed-Solomon which bytes were doubtful, and checks the CRC at the end.
