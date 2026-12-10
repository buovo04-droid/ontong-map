const $ = selector => document.querySelector(selector);

const DEFAULT_MAP_CENTER = {
  latitude: 36.3551511347436,
  longitude: 127.422468533169
};

const state = {
  stores: [],
  visibleStores: [],
  map: null,
  geocoder: null,
  places: null,
  storeMarkers: new Map(),
  storePoints: new Map(),
  addressPoints: new Map(),
  geocodingQueue: Promise.resolve(),
  lastGeocodingStartedAt: 0,
  storeLocationStatuses: new Map(),
  storeMarkerImage: null,
  currentLocationMarker: null,
  infoWindow: null,
  selectionRequest: 0,
  locationRequest: 0,
  markerRequest: 0,
  mapFocusRequest: 0,
  searchRequested: false,
  selectedStoreKey: null,
  mapUnavailableReason: ''
};

const STORE_CATEGORY_GROUPS = [
  {
    label: '카페·디저트',
    keywords: ['커피전문점', '카페', '아이스크림전문점', '제과.제빵']
  },
  {
    label: '식당',
    keywords: ['일반음식점', '서양식전문점', '일식전문점', '중식전문점', '패스트푸드', '치킨전문점', '뷔페', '주점']
  },
  {
    label: '마트·편의점',
    keywords: ['마트', '슈퍼마켓', '할인점', '편의점', '연쇄점', '농산물', '농수축협', '농협식품', '축산물', '수산물', '정육점', '청과물', '건어물', '식음료']
  },
  {
    label: '병원·약국',
    keywords: ['병원', '의료', '약국', '의약품', '내과', '외과', '치과', '안과', '피부과', '산부인과', '소아과', '이비인후과', '한의원', '한방', '정형외과', '신경정신과', '요양']
  },
  {
    label: '생활·서비스',
    keywords: ['서비스', '수리', '세탁', '미용', '이발', '자동차', '통신', '교육', '학원', '교습', '운송', '택시', '버스', '지하철', '주차', '숙박', '호텔', '부동산', '요금', '시설', '여행', '경비', '보관', '직업훈련', '레저', '오락', '예술', '영화', '공연', '대학', '학교', '유치원', '택배', '이민', '기부금', '예식', '웨딩', '헬스클럽', '안마', '피부.체형미']
  }
];

const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}[character]));

const normalizeAddress = value => String(value || '')
  .toLowerCase()
  .replace(/광역시|특별시|특별자치시/g, '')
  .replace(/[\s,，.·()（）\-]/g, '');

function storeKey(store) {
  return [store.n, store.a, store.c].map(normalizeAddress).join('|');
}

function storeCategoryGroup(store) {
  const category = String(store.c || '').toLowerCase();
  const group = STORE_CATEGORY_GROUPS.find(candidate => candidate.keywords
    .some(keyword => category.includes(keyword)));
  return group ? group.label : '기타 판매점';
}

function locationStatusText(status) {
  if (status === 'mapped') {
    return '지도에 표시됨';
  }
  if (status === 'unavailable') {
    return '위치 확인 실패 · 마커 미표시';
  }
  if (status === 'blocked') {
    return '지도 연결 실패 · 마커 미표시';
  }
  return '위치 확인 중';
}

function setStoreLocationStatus(store, status) {
  const key = storeKey(store);
  state.storeLocationStatuses.set(key, status);
  document.querySelectorAll('.card').forEach((card, index) => {
    const visibleStore = state.visibleStores[index];
    if (!visibleStore || storeKey(visibleStore) !== key) {
      return;
    }

    const statusNode = card.querySelector('.location-status');
    statusNode.className = `location-status ${status}`;
    statusNode.textContent = locationStatusText(status);
  });
}

function setStatus(message) {
  $('#status').textContent = message;
}

function setMapStatus(message) {
  $('#mapStatus').textContent = message;
}

function reportMapUnavailable(message) {
  state.mapUnavailableReason = message;
  setMapStatus(message);
  state.visibleStores.forEach(store => setStoreLocationStatus(store, 'blocked'));
}

function showSearchPrompt() {
  state.visibleStores = [];
  $('#count').textContent = '검색 전';
  $('#results').innerHTML = '<p class="empty-results">가맹점명, 주소를 검색하거나 지역·업종을 선택해 찾아보세요.</p>';
  setMapStatus('검색하거나 필터를 적용하면 해당 결과의 위치를 확인합니다.');
}

function currentLocationImage() {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><circle cx="16" cy="16" r="12" fill="#2878e8" stroke="#fff" stroke-width="4"/><circle cx="16" cy="16" r="3" fill="#fff"/></svg>';
  const source = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  return new kakao.maps.MarkerImage(
    source,
    new kakao.maps.Size(32, 32),
    { offset: new kakao.maps.Point(16, 16) }
  );
}

async function boot() {
  try {
    const response = await fetch('stores.json');
    if (!response.ok) {
      throw new Error(`stores.json request failed: ${response.status}`);
    }

    const stores = await response.json();
    if (!Array.isArray(stores)) {
      throw new Error('stores.json must contain an array');
    }

    state.stores = stores;
    setStatus(`가맹점 ${stores.length.toLocaleString()}곳에서 검색할 수 있습니다.`);
    if (state.searchRequested) {
      search();
    } else {
      showSearchPrompt();
    }
    loadMap();
  } catch (error) {
    console.error('가맹점 데이터를 불러오지 못했습니다.', error);
    setStatus('가맹점 데이터를 불러오지 못했습니다. 로컬 웹서버로 실행해 주세요.');
  }
}

function storeLocationImage() {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="48" viewBox="0 0 40 48"><path d="M20 2C10.1 2 3 9.2 3 18.5 3 30 20 46 20 46s17-16 17-27.5C37 9.2 29.9 2 20 2Z" fill="#08764a" stroke="#fff" stroke-width="3"/><path d="M13 18h14v10H13zM12 18l2-7h12l2 7" fill="#fff"/><path d="M18 22h4v6h-4zM15 20h2v2h-2zM23 20h2v2h-2z" fill="#08764a"/></svg>';
  const source = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  return new kakao.maps.MarkerImage(
    source,
    new kakao.maps.Size(40, 48),
    { offset: new kakao.maps.Point(20, 48) }
  );
}

function loadMap() {
  const key = window.KAKAO_MAP_KEY;
  if (!key || key.includes('YOUR_')) {
    $('#keyNotice').hidden = false;
    reportMapUnavailable('카카오 지도 키가 설정되지 않아 가맹점 위치를 확인할 수 없습니다.');
    return;
  }

  const script = document.createElement('script');
  script.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(key)}&libraries=services&autoload=false`;
  script.onload = () => kakao.maps.load(() => {
    state.map = new kakao.maps.Map($('#map'), {
      center: new kakao.maps.LatLng(DEFAULT_MAP_CENTER.latitude, DEFAULT_MAP_CENTER.longitude),
      level: 7
    });
    state.geocoder = new kakao.maps.services.Geocoder();
    state.places = new kakao.maps.services.Places();
    state.mapUnavailableReason = '';
    state.storeMarkerImage = storeLocationImage();
    state.infoWindow = new kakao.maps.InfoWindow({
      zIndex: 6,
      disableAutoPan: true
    });
    state.currentLocationMarker = new kakao.maps.Marker({
      title: '내 위치',
      zIndex: 7,
      image: currentLocationImage()
    });
    $('#locate').disabled = false;
    if (state.searchRequested) {
      renderStoreMarkers(state.mapFocusRequest);
    } else {
      setMapStatus('검색하거나 필터를 적용하면 해당 결과의 위치를 확인합니다.');
    }
  });
  script.onerror = () => {
    setStatus('카카오맵을 불러오지 못했습니다. 키와 등록 도메인을 확인하세요.');
    reportMapUnavailable('카카오 지도 연결 실패 · 가맹점 위치를 확인하지 못했습니다.');
  };
  document.head.appendChild(script);
}

function closeStoreDetails() {
  state.selectionRequest += 1;
  state.mapFocusRequest += 1;
  state.selectedStoreKey = null;
  $('#storeDetail').hidden = true;
  if (state.infoWindow) {
    state.infoWindow.close();
  }
}

function search() {
  const query = $('#q').value.trim().toLowerCase().replace(/\s+/g, '');
  if (query === '내위치' || query === '현재위치') {
    locateCurrentPosition();
    return;
  }

  state.locationRequest += 1;
  state.searchRequested = true;
  closeStoreDetails();
  const focusRequest = ++state.mapFocusRequest;

  const terms = $('#q').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const district = $('#district').value;
  const category = $('#category').value;
  state.visibleStores = state.stores
    .filter(store => (!district || store.a.includes(district))
      && (!category || storeCategoryGroup(store) === category)
      && terms.every(term => `${store.n} ${store.a} ${store.c}`.toLowerCase().includes(term)))
    .slice(0, 100);

  $('#count').textContent = state.visibleStores.length === 100
    ? '상위 100개'
    : `${state.visibleStores.length}개`;
  $('#results').innerHTML = state.visibleStores.length
    ? state.visibleStores.map((store, index) => `
      <button class="card" data-i="${index}" type="button">
        <strong>${escapeHtml(store.n)}</strong>
        <span>${escapeHtml(store.a)}</span>
        <small class="tag">${escapeHtml(store.c)}</small>
        <small class="location-status ${state.storeLocationStatuses.get(storeKey(store)) || 'pending'}">${locationStatusText(state.storeLocationStatuses.get(storeKey(store)) || 'pending')}</small>
      </button>
    `).join('')
    : '<p class="empty-results">검색 결과가 없습니다.</p>';
  setStatus(`전체 ${state.stores.length.toLocaleString()}개 중 조건에 맞는 결과를 표시합니다.`);

  if (state.searchRequested && state.map && state.geocoder) {
    renderStoreMarkers(focusRequest);
  } else if (state.mapUnavailableReason) {
    reportMapUnavailable(state.mapUnavailableReason);
  } else if (!state.searchRequested) {
    setMapStatus('검색하거나 필터를 적용하면 해당 결과의 위치를 확인합니다.');
  } else {
    setMapStatus('지도와 가맹점 위치 정보를 준비하고 있습니다.');
  }
}

function isValidCoordinate(latitude, longitude) {
  return Number.isFinite(latitude)
    && Number.isFinite(longitude)
    && latitude >= -90
    && latitude <= 90
    && longitude >= -180
    && longitude <= 180;
}

function addressMatchesStore(query, result) {
  const mainAddress = String(query || '').split(/[,(（]/, 1)[0].trim();
  const normalizedQuery = normalizeAddress(mainAddress);
  const buildingNumber = mainAddress.match(/(\d+(?:-\d+)?)\s*$/);
  const resultAddresses = [
    result.road_address && result.road_address.address_name,
    result.address && result.address.address_name
  ].filter(Boolean);

  if (!normalizedQuery || resultAddresses.length === 0) {
    return false;
  }

  return resultAddresses.some(address => {
    const normalizedResult = normalizeAddress(address);
    if (normalizedResult === normalizedQuery) {
      return true;
    }

    if (!buildingNumber) {
      return false;
    }

    const number = normalizeAddress(buildingNumber[1]);
    const roadPrefix = normalizeAddress(mainAddress.slice(0, buildingNumber.index));
    return roadPrefix.length > 0
      && normalizedResult.startsWith(roadPrefix)
      && normalizedResult.endsWith(number);
  });
}

function coordinateFromAddressResult(result) {
  const latitude = Number(result.y);
  const longitude = Number(result.x);
  return isValidCoordinate(latitude, longitude)
    ? new kakao.maps.LatLng(latitude, longitude)
    : null;
}

function geocodingQuery(address) {
  return String(address || '').split(/[,(（]/, 1)[0].trim();
}

function resolveStorePoint(store) {
  const cacheKey = normalizeAddress(store.a);
  if (!cacheKey) {
    return Promise.resolve(null);
  }
  if (state.addressPoints.has(cacheKey)) {
    return state.addressPoints.get(cacheKey);
  }

  const request = state.geocodingQueue.then(() => new Promise(resolve => {
    const interval = Math.max(0, 150 - (Date.now() - state.lastGeocodingStartedAt));
    window.setTimeout(() => {
      state.lastGeocodingStartedAt = Date.now();
      state.geocoder.addressSearch(geocodingQuery(store.a), (results, status) => {
        const result = status === kakao.maps.services.Status.OK
          ? results.find(candidate => addressMatchesStore(store.a, candidate))
          : null;
        const point = result && coordinateFromAddressResult(result);
        if (!point) {
          resolve(null);
          return;
        }

        state.geocoder.coord2Address(point.getLng(), point.getLat(), (addressResults, addressStatus) => {
          const verifiedAddress = addressStatus === kakao.maps.services.Status.OK
            && Array.isArray(addressResults)
            ? addressResults.find(candidate => addressMatchesStore(store.a, candidate))
            : null;
          resolve(verifiedAddress ? point : null);
        });
      }, { analyze_type: 'similar' });
    }, interval);
  })).catch(error => {
    if (state.addressPoints.get(cacheKey) === request) {
      state.addressPoints.delete(cacheKey);
    }
    throw error;
  });
  state.addressPoints.set(cacheKey, request);
  state.geocodingQueue = request.then(() => undefined, () => undefined);
  return request;
}

function openStoreInfoWindow(store, marker) {
  state.infoWindow.setContent(`
    <div class="map-info">
      <strong>${escapeHtml(store.n)}</strong>
      <br><small>${escapeHtml(store.a)}</small>
      <br><small>${escapeHtml(store.c)}</small>
    </div>
  `);
  state.infoWindow.open(state.map, marker);
}

function createStoreMarker(store, point) {
  const key = storeKey(store);
  let marker = state.storeMarkers.get(key);
  if (!marker) {
    marker = new kakao.maps.Marker({
      position: point,
      image: state.storeMarkerImage,
      title: store.n,
      zIndex: 4
    });
    marker.addListener('click', () => {
      const index = state.visibleStores.findIndex(candidate => storeKey(candidate) === key);
      showStoreDetails(store, index, marker, state.storePoints.get(key));
    });
    state.storeMarkers.set(key, marker);
  } else {
    marker.setPosition(point);
  }
  marker.setMap(state.map);
  return marker;
}

function fitStoreMarkers(stores) {
  const points = stores
    .map(store => state.storePoints.get(storeKey(store)))
    .filter(Boolean);
  if (points.length === 0) {
    return;
  }

  state.map.relayout();
  if (points.length === 1) {
    state.map.setLevel(5);
    state.map.setCenter(points[0]);
    return;
  }

  const bounds = new kakao.maps.LatLngBounds();
  points.forEach(point => bounds.extend(point));
  state.map.setBounds(bounds, 40);
}

function renderStoreMarkers(focusRequest = state.mapFocusRequest) {
  if (!state.map || !state.geocoder) {
    return;
  }

  const requestId = ++state.markerRequest;
  const stores = [];
  const activeKeys = new Set();
  state.visibleStores.forEach(store => {
    const key = storeKey(store);
    if (!activeKeys.has(key)) {
      activeKeys.add(key);
      stores.push(store);
    }
  });

  state.storeMarkers.forEach((marker, key) => {
    if (!activeKeys.has(key)) {
      marker.setMap(null);
      state.storeMarkers.delete(key);
    }
  });

  if (stores.length === 0) {
    setMapStatus('표시할 검색 결과가 없습니다.');
    return;
  }

  let mapped = 0;
  let unavailable = 0;
  let processed = 0;
  const pending = [];
  stores.forEach(store => {
    const point = state.storePoints.get(storeKey(store));
    if (!point) {
      pending.push(store);
      setStoreLocationStatus(store, 'pending');
      return;
    }

    createStoreMarker(store, point);
    setStoreLocationStatus(store, 'mapped');
    mapped += 1;
    processed += 1;
  });

  const updateMapStatus = () => {
    setMapStatus(`위치 확인 ${processed}/${stores.length} · 지도 마커 ${mapped}개 · 확인 실패 ${unavailable}개`);
  };
  updateMapStatus();

  const processNext = index => {
    if (requestId !== state.markerRequest) {
      return;
    }
    if (index >= pending.length) {
      setMapStatus(`검색 결과 ${stores.length}곳 · 지도 마커 ${mapped}개 · 좌표 확인 실패 ${unavailable}개`);
      if (focusRequest === state.mapFocusRequest) {
        fitStoreMarkers(stores);
      }
      return;
    }

    const store = pending[index];
    const handleResolvedPoint = point => {
      if (requestId !== state.markerRequest) {
        return;
      }

      const key = storeKey(store);
      if (point) {
        state.storePoints.set(key, point);
        const marker = createStoreMarker(store, point);
        setStoreLocationStatus(store, 'mapped');
        mapped += 1;
        if (state.selectedStoreKey === key) {
          openStoreInfoWindow(store, marker);
          loadPlaceDetails(store, point, state.selectionRequest);
        }
      } else {
        setStoreLocationStatus(store, 'unavailable');
        unavailable += 1;
        if (state.selectedStoreKey === key) {
          $('#detailPhone').textContent = '제공 정보 없음';
          setStatus('주소 좌표를 확인하지 못해 지도 마커를 표시하지 않았습니다.');
        }
      }

      processed += 1;
      updateMapStatus();
      window.setTimeout(() => processNext(index + 1), 150);
    };

    resolveStorePoint(store).then(handleResolvedPoint, error => {
      console.error('가맹점 주소 좌표를 변환하지 못했습니다.', error);
      if (requestId === state.markerRequest) {
        setStatus('주소 좌표 변환 중 오류가 발생했습니다. 잠시 후 다시 검색해 주세요.');
      }
      handleResolvedPoint(null);
    });
  };

  processNext(0);
}

function locationErrorMessage(error) {
  if (error.code === 1) {
    return '위치 권한이 거부되었습니다. 브라우저 설정에서 위치 권한을 허용해 주세요.';
  }
  if (error.code === 2) {
    return '현재 위치를 가져오지 못했습니다. 기기의 위치 서비스 설정을 확인해 주세요.';
  }
  if (error.code === 3) {
    return '현재 위치 확인 시간이 초과되었습니다. 다시 시도해 주세요.';
  }
  return '현재 위치를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.';
}

function locateCurrentPosition() {
  if (!navigator.geolocation) {
    setStatus('이 브라우저에서는 현재 위치 기능을 사용할 수 없습니다.');
    return;
  }
  if (!state.map || !state.currentLocationMarker) {
    setStatus('카카오 지도가 아직 준비되지 않았습니다. 잠시 후 다시 시도해 주세요.');
    return;
  }

  closeStoreDetails();
  const requestId = ++state.locationRequest;
  state.markerRequest += 1;
  state.searchRequested = false;
  state.visibleStores = [];
  state.storeMarkers.forEach(marker => marker.setMap(null));
  state.currentLocationMarker.setMap(null);
  $('#count').textContent = '현재 위치';
  $('#results').innerHTML = '<p class="empty-results">브라우저 위치 권한을 확인하는 중입니다.</p>';
  $('#currentLocationLegend').hidden = true;
  setStatus('현재 위치를 확인하는 중입니다.');
  setMapStatus('현재 위치 확인 중');

  navigator.geolocation.getCurrentPosition(position => {
    if (requestId !== state.locationRequest) {
      return;
    }

    const latitude = Number(position.coords.latitude);
    const longitude = Number(position.coords.longitude);
    if (!isValidCoordinate(latitude, longitude)) {
      setStatus('브라우저에서 유효한 위도와 경도를 받지 못했습니다.');
      setMapStatus('현재 위치를 확인하지 못했습니다.');
      return;
    }

    const point = new kakao.maps.LatLng(latitude, longitude);
    state.map.relayout();
    state.currentLocationMarker.setPosition(point);
    state.currentLocationMarker.setMap(state.map);
    state.map.setLevel(5);
    state.map.setCenter(point);
    $('#q').value = '';
    $('#results').innerHTML = '<p class="empty-results">현재 위치 주변 지도를 보고 있습니다. 업종이나 지역을 선택해 가맹점을 확인하세요.</p>';
    $('#currentLocationLegend').hidden = false;
    setStatus('현재 위치로 지도를 이동했습니다. 주변 가맹점은 지역이나 업종을 선택해 확인할 수 있습니다.');
    setMapStatus('내 위치 주변 지도 · 검색이나 필터로 가맹점을 표시할 수 있습니다.');
  }, error => {
    if (requestId !== state.locationRequest) {
      return;
    }

    setStatus(locationErrorMessage(error));
    setMapStatus('현재 위치를 확인하지 못했습니다.');
    $('#results').innerHTML = '<p class="empty-results">위치 권한을 확인한 뒤 검색창에 “내 위치”를 입력해 다시 시도해 주세요.</p>';
  }, {
    enableHighAccuracy: false,
    timeout: 10000,
    maximumAge: 60000
  });
}

function normalizeBusinessName(value) {
  return normalizeAddress(value)
    .replace(/^(주식회사|유한회사)/, '')
    .replace(/(주식회사|유한회사)$/, '');
}

function namesMatch(storeName, placeName) {
  const store = normalizeBusinessName(storeName);
  const place = normalizeBusinessName(placeName);
  if (!store || !place) {
    return false;
  }

  const shorterLength = Math.min(store.length, place.length);
  const longerLength = Math.max(store.length, place.length);
  return store === place
    || (shorterLength >= 4
      && (store.includes(place) || place.includes(store))
      && shorterLength / longerLength >= 0.65);
}

function distanceMeters(firstLatitude, firstLongitude, secondLatitude, secondLongitude) {
  const radians = degrees => degrees * Math.PI / 180;
  const latitudeDifference = radians(secondLatitude - firstLatitude);
  const longitudeDifference = radians(secondLongitude - firstLongitude);
  const firstLatitudeRadians = radians(firstLatitude);
  const secondLatitudeRadians = radians(secondLatitude);
  const haversine = Math.sin(latitudeDifference / 2) ** 2
    + Math.cos(firstLatitudeRadians)
    * Math.cos(secondLatitudeRadians)
    * Math.sin(longitudeDifference / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

function findMatchingPlace(results, store, point) {
  const latitude = point.getLat();
  const longitude = point.getLng();

  return results
    .filter(place => namesMatch(store.n, place.place_name))
    .map(place => {
      const placeLatitude = Number(place.y);
      const placeLongitude = Number(place.x);
      if (!isValidCoordinate(placeLatitude, placeLongitude)) {
        return null;
      }

      return {
        place,
        distance: distanceMeters(latitude, longitude, placeLatitude, placeLongitude)
      };
    })
    .filter(candidate => candidate && candidate.distance <= 500)
    .sort((first, second) => first.distance - second.distance)[0]?.place || null;
}

function safeKakaoPlaceUrl(value) {
  try {
    const url = new URL(value);
    if (!['place.map.kakao.com', 'map.kakao.com'].includes(url.hostname)
      || !['http:', 'https:'].includes(url.protocol)) {
      return '';
    }
    url.protocol = 'https:';
    return url.href;
  } catch {
    return '';
  }
}

function loadPlaceDetails(store, point, requestId) {
  const phone = $('#detailPhone');
  const link = $('#detailMapLink');
  phone.textContent = '조회 중...';
  link.hidden = true;

  const keyword = store.n.trim().slice(0, 100);
  state.places.keywordSearch(keyword, (results, status) => {
    if (requestId !== state.selectionRequest) {
      return;
    }

    const place = status === kakao.maps.services.Status.OK
      ? findMatchingPlace(results, store, point)
      : null;
    if (!place) {
      phone.textContent = '제공 정보 없음';
      return;
    }

    phone.textContent = String(place.phone || '').trim() || '제공 정보 없음';
    const placeUrl = safeKakaoPlaceUrl(place.place_url);
    if (placeUrl) {
      link.href = placeUrl;
      link.hidden = false;
    }
  }, {
    location: point,
    radius: 500,
    sort: 'distance'
  });
}

function showStoreDetails(store, index, marker, point) {
  if (!store) {
    return;
  }

  const key = storeKey(store);
  const requestId = ++state.selectionRequest;
  state.mapFocusRequest += 1;
  state.selectedStoreKey = key;

  $('#storeDetail').hidden = false;
  $('#detailName').textContent = store.n;
  $('#detailAddress').textContent = store.a;
  $('#detailCategory').textContent = store.c;
  $('#detailPhone').textContent = point ? '조회 중...' : '위치 확인 중...';
  $('#detailMenu').textContent = '제공 정보 없음';
  $('#detailHours').textContent = '제공 정보 없음';
  $('#detailMapLink').hidden = true;
  document.querySelectorAll('.card').forEach((card, cardIndex) => {
    card.classList.toggle('active', index === cardIndex);
  });

  if (!state.geocoder || !state.map) {
    setStatus('카카오 지도가 아직 준비되지 않았습니다. 잠시 후 다시 시도해 주세요.');
    return;
  }

  state.infoWindow.close();
  const resolvedPoint = point || state.storePoints.get(key);
  if (marker && resolvedPoint) {
    openStoreInfoWindow(store, marker);
    loadPlaceDetails(store, resolvedPoint, requestId);
    setStatus('선택한 가맹점의 상세정보를 표시합니다. 지도 중심은 이동하지 않습니다.');
    return;
  }

  setStatus('가맹점 주소의 위치를 확인하고 있습니다. 확인되지 않은 좌표는 표시하지 않습니다.');
  if (state.storeLocationStatuses.get(key) === 'unavailable') {
    $('#detailPhone').textContent = '제공 정보 없음';
  }
}

function showStore(index) {
  const store = state.visibleStores[index];
  if (store) {
    showStoreDetails(
      store,
      index,
      state.storeMarkers.get(storeKey(store)),
      state.storePoints.get(storeKey(store))
    );
  }
}

$('#go').addEventListener('click', search);
$('#locate').addEventListener('click', locateCurrentPosition);
$('#q').addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    search();
  }
});
$('#district').addEventListener('change', search);
$('#category').addEventListener('change', search);
$('#results').addEventListener('click', event => {
  const button = event.target.closest('[data-i]');
  if (button) {
    showStore(Number(button.dataset.i));
  }
});
$('#closeDetail').addEventListener('click', closeStoreDetails);

boot();
