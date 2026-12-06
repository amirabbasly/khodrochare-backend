const { hash, HttpError } = require('./domain');
const TEHRAN_NEIGHBORHOODS = [
  'تجریش', 'میدان تجریش', 'نیاوران', 'جماران', 'زعفرانیه', 'ولنجک', 'الهیه', 'فرشته',
  'قیطریه', 'پاسداران', 'هروی', 'اقدسیه', 'دارآباد', 'سعادت آباد', 'شهرک غرب', 'مرزداران',
  'پونک', 'جنت آباد', 'صادقیه', 'تهرانپارس', 'نارمک', 'حکیمیه', 'اکباتان', 'ستارخان',
  'یوسف آباد', 'امیرآباد', 'ونک', 'گیشا', 'میرداماد', 'عباس آباد', 'منیریه', 'نازی آباد',
  'بازار تهران', 'میدان ونک', 'میدان آزادی', 'میدان ولیعصر',
];
function normalizePersian(value) {
  return String(value || '').replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[‌\s]+/g, ' ').trim().toLocaleLowerCase('fa');
}
function addressFeature(feature) {
  const p = feature.properties || {};
  const [longitude, latitude] = feature.geometry?.coordinates || [];
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  if (p.countrycode && p.countrycode.toLowerCase() !== 'ir') return null;
  const city = p.city || p.town || p.village || p.municipality || p.county || '';
  const district = p.district || p.suburb || p.locality || p.neighbourhood || '';
  const street = p.street || p.name || district || '';
  const province = p.state || p.province || '';
  const label = [...new Set([province, city, district, street].filter(Boolean))].join('، ').slice(0, 300);
  if (!label) return null;
  return { id: hash(JSON.stringify([latitude, longitude, label])), latitude, longitude, province, city, district, street, label };
}
function createGeocoder({ redis, config }) {
  async function fetchPlaces(path, params) {
    const url = new URL(path, config.PHOTON_URL || 'https://photon.komoot.io');
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    const key = `geocode:v1:${hash(url.href)}`;
    const cached = await redis.get(key);
    if (cached) {
      const places = JSON.parse(cached);
      for (const place of places) await redis.set(`place:${place.id}`, JSON.stringify(place), 'EX', 3600);
      return places;
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { 'Accept-Language': 'fa', 'User-Agent': 'Khodrochare/1.0' } });
      if (!response.ok) throw new Error('Geocoder unavailable');
      const data = await response.json();
      if (!Array.isArray(data.features)) throw new Error('Invalid geocoder response');
      const places = data.features.map(addressFeature).filter(Boolean);
      await redis.set(key, JSON.stringify(places), 'EX', 900);
      for (const place of places) await redis.set(`place:${place.id}`, JSON.stringify(place), 'EX', 3600);
      return places;
    } catch { throw new HttpError(503, 'Address search unavailable'); }
  }
  async function resolve(id, point) {
    if (id) {
      const value = await redis.get(`place:${id}`);
      if (!value) throw new HttpError(400, 'Address selection expired; search again');
      return JSON.parse(value);
    }
    const places = await fetchPlaces('/reverse', { lat: point.latitude, lon: point.longitude, limit: 1 });
    if (!places.length) throw new HttpError(400, 'Street address not found');
    // Reverse geocoding names the selected point without moving it to a street centroid.
    const place = { ...places[0], ...point };
    place.id = hash(JSON.stringify([place.latitude, place.longitude, place.label]));
    return place;
  }
  async function search(query) {
    const normalized = normalizePersian(query);
    const knownTehranArea = TEHRAN_NEIGHBORHOODS.some(area => normalized.includes(normalizePersian(area)));
    const contextualQuery = knownTehranArea && !normalized.includes('تهران') ? `${query} تهران` : query;
    // Search all Photon layers: district and locality matches matter for Iranian neighborhood names.
    return fetchPlaces('/api', { q: contextualQuery, limit: 10, countrycode: 'IR', lang: 'fa' });
  }
  return { search, resolve };
}
module.exports = { createGeocoder, addressFeature };
