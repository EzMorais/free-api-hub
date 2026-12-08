# Free API Hub research

Accessed: 2026-12-07. Catalog contains 69 APIs across 12 categories. No-key live probes: 37 passed, 1 failed; 31 keyed APIs need credentials.

## Category counts

| Category | Count |
|---|---:|
| LLMs & Embeddings (`llm`) | 10 |
| Search & Knowledge (`search`) | 9 |
| Media (`media`) | 8 |
| Reference Data (`data`) | 6 |
| Geospatial (`geo`) | 5 |
| Weather (`weather`) | 3 |
| Developer Tools (`dev`) | 8 |
| Finance (`finance`) | 5 |
| AI Utilities (`ai-tools`) | 5 |
| Communication (`communication`) | 4 |
| Productivity (`productivity`) | 3 |
| Science (`science`) | 3 |

## Top 10 picks

- **Open-Meteo** — No-key global forecasts, historical weather and air quality; clear non-commercial terms.
- **Google AI Studio / Gemini** — Multimodal model API with free access; free-tier prompts may improve Google products.
- **GroqCloud** — Fast OpenAI-compatible chat and transcription endpoints with model-specific rate limits.
- **Cloudflare Workers AI** — Hosted inference with a documented daily neuron allocation.
- **OpenRouter Free Models** — One API for a changing selection of free models; provider availability varies.
- **Crossref REST API** — Useful keyless scholarly metadata with a recommended polite pool.
- **OpenAlex API** — Search scholarly works and entities; basic keyless queries and CC0 data.
- **GitHub REST API** — Read public repositories, issues, releases and users with known rate limits.
- **World Bank Indicators API** — Broad keyless economic and development indicators.
- **OpenStreetMap Nominatim** — Practical forward and reverse geocoding when its strict use policy is followed.

## Traps found

- **Training on free-tier data:** Google AI Studio/Gemini says free-tier requests may be used to improve Google products; paid-tier handling differs.
- **Trial-only:** Cohere trial keys are for prototyping; production access needs a production key. NVIDIA NIM access is treated as evaluation because no recurring allowance was confirmed.
- **Commercial limits:** Open-Meteo free access is non-commercial; commercial use requires a paid plan. Several open datasets have attribution or share-alike obligations.
- **Attribution and rate limits:** Nominatim public service allows at most one request per second and requires app identification and attribution.
- **Card and signup:** 31 APIs require keys/accounts. Google Cloud Vision requires a billing-enabled project, so `cardRequired` is true.
- **Variable limits and availability:** Free LLM quotas often depend on model, project, region or account. Some demo services can throttle or change access.

## Quality pass

Rewrote all 69 descriptions with API-specific capabilities and removed quota boilerplate. Replaced vendor/domain fragments in all 69 subcategories with capability labels. Changed homepages to product landing pages, corrected docs entry points, and set signup links to account or developer consoles where applicable. Removed generic filler notes, moved DataCite into `science`, and kept Wikipedia REST summaries distinct from OpenSearch suggestions. Reprobed the six earlier failures with `curl.exe`, a descriptive User-Agent and a 15-second timeout: crates.io, Gutendex, Open Food Facts, DataCite and ECB returned HTTP 200; Maven Central timed out again and remains `probe-failed`.

## Complete API table

| API | Category / subcategory | Auth | Free-tier summary | Verification |
|---|---|---|---|---|
| [Cerebras Inference](https://inference-docs.cerebras.ai/) | llm / `chat` | api-key (`CEREBRAS_API_KEY`) | free developer limits vary by model/account | needs-key |
| [Cloudflare Workers AI](https://developers.cloudflare.com/workers-ai/) | llm / `inference` | bearer (`CLOUDFLARE_API_TOKEN`) | 10,000 Neurons/day on Workers Free | needs-key |
| [Cohere Trial API](https://docs.cohere.com/docs/rate-limits) | llm / `embeddings` | api-key (`COHERE_API_KEY`) | trial rate limits vary by endpoint | needs-key |
| [Google AI Studio / Gemini](https://ai.google.dev/gemini-api/docs) | llm / `multimodal` | api-key (`GEMINI_API_KEY`) | varies by model/project; see rate-limit dashboard | needs-key |
| [GroqCloud](https://console.groq.com/docs/quickstart) | llm / `chat` | api-key (`GROQ_API_KEY`) | per-model RPM/RPD/TPM/TPD; account-specific | needs-key |
| [Hugging Face Inference Providers](https://huggingface.co/docs/inference-providers/index) | llm / `inference` | bearer (`HF_TOKEN`) | $0.10 monthly credits for free users; provider capacity varies | needs-key |
| [Mistral API](https://docs.mistral.ai/api/) | llm / `chat` | bearer (`MISTRAL_API_KEY`) | Free API mode limits vary by organization/model | needs-key |
| [NVIDIA NIM API Catalog](https://docs.nvidia.com/nim/) | llm / `inference` | bearer (`NVIDIA_API_KEY`) | evaluation credits/limits vary; recurring allowance not published | needs-key |
| [OpenRouter Free Models](https://openrouter.ai/docs/api-reference/limits) | llm / `chat` | bearer (`OPENROUTER_API_KEY`) | free-model rate limits vary; account limits endpoint | needs-key |
| [SambaNova Cloud API](https://docs.sambanova.ai/cloud/) | llm / `chat` | api-key (`SAMBANOVA_API_KEY`) | free recurring quota not published | needs-key |
| [Crossref REST API](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) | search / `academic` | none | public pool; rate varies; polite pool recommended | probe-ok |
| [DuckDuckGo Instant Answer API](https://duckduckgo.com/api) | search / `web-search` | none | not published; not general web search | probe-ok |
| [Hacker News API](https://github.com/HackerNews/API) | search / `news` | none | not published | probe-ok |
| [Internet Archive Metadata API](https://archive.org/developers/metadata.html) | search / `archive` | none | not published | probe-ok |
| [OpenAlex API](https://docs.openalex.org/) | search / `academic` | none | basic no-key budget; free key grants $1/day usage | probe-ok |
| [Stack Exchange API](https://api.stackexchange.com/docs) | search / `qa` | query-key (`STACKEXCHANGE_KEY`) | 300 requests/day without key; quota-based | needs-key |
| [Wikidata API](https://www.wikidata.org/wiki/Wikidata:Data_access) | search / `reference` | none | not published; public query service throttles heavy requests | probe-ok |
| [Wikipedia OpenSearch](https://www.mediawiki.org/wiki/API:Opensearch) | search / `web-search` | none | not published; Wikimedia etiquette applies | probe-ok |
| [Wikipedia REST API](https://www.mediawiki.org/wiki/API:REST_API) | search / `reference` | none | not published; follow Wikimedia API etiquette | probe-ok |
| [GIPHY API](https://developers.giphy.com/docs/api/) | media / `gifs` | api-key (`GIPHY_API_KEY`) | limits vary by key tier | needs-key |
| [Gutendex](https://gutendex.com/) | media / `books` | none | not published | probe-ok |
| [Lorem Picsum](https://picsum.photos/) | media / `images` | none | not published | probe-ok |
| [NASA Open APIs](https://api.nasa.gov/) | media / `datasets` | query-key (`NASA_API_KEY`) | DEMO_KEY small test quota; registered key quota varies | needs-key |
| [Open Library APIs](https://openlibrary.org/developers/api) | media / `books` | none | not published; identify User-Agent and cache | probe-ok |
| [Pexels API](https://www.pexels.com/api/documentation/) | media / `stock-photos` | api-key (`PEXELS_API_KEY`) | 200 requests/hour and 20,000/month default | needs-key |
| [Unsplash API](https://unsplash.com/documentation) | media / `stock-photos` | bearer (`UNSPLASH_ACCESS_KEY`) | 50 requests/hour demo; production quota by approval | needs-key |
| [Wikimedia Commons API](https://www.mediawiki.org/wiki/API:Imageinfo) | media / `images` | none | not published; each asset license varies | probe-ok |
| [Genderize.io](https://genderize.io/documentation) | data / `reference` | none | 100 requests/day free | probe-ok |
| [Nager.Date Public Holidays](https://date.nager.at/Api) | data / `holidays` | none | not published | probe-ok |
| [Open Food Facts API](https://openfoodfacts.github.io/openfoodfacts-server/api/) | data / `food` | none | not published; identify User-Agent and respect limits | probe-ok |
| [PokéAPI](https://pokeapi.co/docs/v2) | data / `games` | none | not published; cache results | probe-ok |
| [REST Countries](https://restcountries.com/) | data / `countries` | none | not published | probe-ok |
| [World Bank Indicators API](https://datahelpdesk.worldbank.org/knowledgebase/articles/889392) | data / `economics` | none | not published | probe-ok |
| [BigDataCloud Client IP Geolocation](https://www.bigdatacloud.com/docs/api) | geo / `ip-geolocation` | none | not published for client IP endpoint | probe-ok |
| [Geoapify Geocoding API](https://apidocs.geoapify.com/docs/geocoding/forward-geocoding/) | geo / `geocoding` | query-key (`GEOAPIFY_API_KEY`) | 3,000 credits/day recurring | needs-key |
| [OpenStreetMap Nominatim](https://nominatim.org/release-docs/latest/api/Search/) | geo / `geocoding` | none | maximum 1 request/second; attribution required | probe-ok |
| [Photon Geocoder](https://github.com/komoot/photon) | geo / `geocoding` | none | not published; public instance fair use | probe-ok |
| [US Census Geocoder](https://geocoding.geo.census.gov/geocoder/) | geo / `geocoding` | none | not published | probe-ok |
| [NOAA Weather API](https://www.weather.gov/documentation/services-web-api) | weather / `forecast` | none | not published; identify User-Agent | probe-ok |
| [Open-Meteo](https://open-meteo.com/en/docs) | weather / `forecast` | none | 10,000 requests/day non-commercial use | probe-ok |
| [OpenWeather Current Weather](https://openweathermap.org/guide) | weather / `forecast` | query-key (`OPENWEATHER_API_KEY`) | 1,000 calls/day on One Call; other free plan limits vary | needs-key |
| [crates.io API](https://crates.io/data-access) | dev / `packages` | none | 1 request/second recommended | probe-ok |
| [Docker Hub Registry API](https://docs.docker.com/docker-hub/api/latest/) | dev / `containers` | bearer (`DOCKERHUB_TOKEN`) | anonymous pulls limited; limits vary by plan/IP | needs-key |
| [GitHub REST API](https://docs.github.com/en/rest) | dev / `code` | bearer (`GITHUB_TOKEN`) | 60 requests/hour unauthenticated; 5,000/hour authenticated | needs-key |
| [Libraries.io API](https://libraries.io/api) | dev / `packages` | query-key (`LIBRARIES_IO_API_KEY`) | free API allowance not published | needs-key |
| [Maven Central Search API](https://central.sonatype.org/search/rest-api-guide/) | dev / `packages` | none | not published; use responsibly | probe-failed |
| [npm Registry API](https://github.com/npm/registry/blob/master/docs/REGISTRY-API.md) | dev / `packages` | none | not published | probe-ok |
| [PyPI JSON API](https://docs.pypi.org/api/json/) | dev / `packages` | none | not published; fair use | probe-ok |
| [RubyGems API](https://guides.rubygems.org/rubygems-org-api/) | dev / `packages` | none | not published | probe-ok |
| [Alpha Vantage](https://www.alphavantage.co/documentation/) | finance / `stocks` | query-key (`ALPHAVANTAGE_API_KEY`) | 25 requests/day free key | needs-key |
| [CoinGecko API Demo](https://docs.coingecko.com/reference/introduction) | finance / `crypto` | demo-key (`COINGECKO_DEMO_API_KEY`) | 30 calls/minute on Demo plan | needs-key |
| [CoinPaprika API](https://docs.coinpaprika.com/) | finance / `crypto` | none | free limits not published as fixed quota | probe-ok |
| [ECB Data API](https://data.ecb.europa.eu/help/api/overview) | finance / `macro` | none | not published | probe-ok |
| [Frankfurter API](https://frankfurter.dev/) | finance / `fx` | none | not published | probe-ok |
| [DeepL API Free](https://developers.deepl.com/docs/getting-started/your-first-api-request) | ai-tools / `translation` | bearer (`DEEPL_AUTH_KEY`) | 500,000 characters/month | needs-key |
| [Google Cloud Vision API](https://cloud.google.com/vision/docs) | ai-tools / `vision` | api-key (`GOOGLE_CLOUD_API_KEY`) | 1,000 units/month free for selected features | needs-key |
| [LanguageTool Public API](https://languagetool.org/http-api/) | ai-tools / `nlp` | none | not published; limited public use | probe-ok |
| [LibreTranslate Demo API](https://docs.libretranslate.com/) | ai-tools / `translation` | none | demo usage limited; exact recurring quota not published | probe-ok |
| [Perspective API](https://developers.perspectiveapi.com/s/docs-get-started) | ai-tools / `moderation` | query-key (`PERSPECTIVE_API_KEY`) | not published; application required | needs-key |
| [Brevo API](https://developers.brevo.com/) | communication / `email` | api-key (`BREVO_API_KEY`) | 300 emails/day | needs-key |
| [ntfy](https://docs.ntfy.sh/) | communication / `push` | none | not published; public server limits apply | probe-ok |
| [Resend Email API](https://resend.com/docs/api-reference/introduction) | communication / `email` | bearer (`RESEND_API_KEY`) | 3,000 emails/month, 100/day | needs-key |
| [Telegram Bot API](https://core.telegram.org/bots/api) | communication / `bots` | bearer (`TELEGRAM_BOT_TOKEN`) | no API fee; anti-spam limits not published | needs-key |
| [Google Calendar API](https://developers.google.com/workspace/calendar/api/v3/reference) | productivity / `calendar` | oauth (`GOOGLE_OAUTH_TOKEN`) | project-specific API quota; no tier-wide request allowance | needs-key |
| [Notion API](https://developers.notion.com/reference/intro) | productivity / `notes` | bearer (`NOTION_API_KEY`) | average 3 requests/second per integration | needs-key |
| [Todoist REST API](https://developer.todoist.com/rest/v2/) | productivity / `tasks` | bearer (`TODOIST_API_TOKEN`) | limits vary by endpoint; see docs | needs-key |
| [arXiv API](https://info.arxiv.org/help/api/user-manual.html) | science / `papers` | none | 3-second delay between requests recommended | probe-ok |
| [DataCite REST API](https://support.datacite.org/docs/api) | science / `research-data` | none | not published | probe-ok |
| [USGS Earthquake API](https://earthquake.usgs.gov/fdsnws/event/1/) | science / `geoscience` | none | not published | probe-ok |

## Methodology

Official API documentation and pricing/free-access pages are linked per entry. Limits use published values where available and say `not published` or account/model-specific when vendors provide no stable public number. Commercial use and data-training terms are `unknown` where the reviewed official references do not state a clear rule. This is a research snapshot, not a service-level guarantee.

No-key endpoints were probed from this machine using `curl.exe` and a 10-second timeout in the initial pass. The six initial failures were retried with `User-Agent: free-api-hub/0.1 (+local research)` and a 15-second timeout. Five returned HTTP 200; Maven Central timed out after 15 seconds with no response bytes. Health records include status, latency and UTC timestamp. The final no-key total is 37 passing and 1 failing; 31 keyed APIs have no available environment key. Environment variable names were checked without reading or writing their values.
