# English Frequency Wordlist (`freq_en.txt.gz`)

Compact 50,000-word English frequency rank list used by `clep-dictionary` to partition Webster's 1913 Word of the Day candidates into Zipf familiarity bands (`familiar`, `mid_tail`, `rare_gem`).

## Provenance

- **Upstream project:** [wolfgarbe/SymSpell](https://github.com/wolfgarbe/SymSpell)
- **Source file:** `https://raw.githubusercontent.com/wolfgarbe/SymSpell/master/SymSpell/frequency_dictionary_en_82_765.txt`
- **Format:** Gzip-compressed plain text, one lowercase ASCII single-word entry per line in descending corpus frequency order (50,000 lines; line number = 1-based frequency rank).

## Generation Command

Downloaded `frequency_dictionary_en_82_765.txt`, stripped the leading UTF-8 BOM, took column 1 of the first 50,000 lowercase single-word entries, and compressed reproducibly with `gzip -n -9`:

```bash
curl -fsSL https://raw.githubusercontent.com/wolfgarbe/SymSpell/master/SymSpell/frequency_dictionary_en_82_765.txt \
  | sed '1s/^\xEF\xBB\xBF//' \
  | cut -d' ' -f1 \
  | grep -E '^[a-z]+$' \
  | head -n 50000 \
  | gzip -n -9 > crates/clep-dictionary/data/freq_en.txt.gz
```

## License

Wolf Garbe's SymSpell frequency dictionary is distributed under the MIT License:

```text
MIT License

Copyright (c) 2025 Wolf Garbe

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
