const $ = selector => document.querySelector(selector);

const state = {
  stores: [],
  visibleStores: [],
  map: null,
  geocoder: null,
  places: null,
  storeMarker: null,
  currentMarker: null,
  infoWindow: null,
  selectionRequest: 0,
  locationRequest: 0
};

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

function setStatus(message) {
  $('#status').textContent = message;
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
    setStatus(`가맹점 ${stores.length.toLocaleString()}곳을 불러왔습니다.`);
    search();
    loadMap();
  } catch (error) {
    console.error('가맹점 데이터를 불러오지 못했습니다.', error);
    setStatus('가맹점 데이터를 불러오지 못했습니다. 로컬 웹서버로 실행해 주세요.');
  }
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

function loadMap() {
  const key = window.KAKAO_MAP_KEY;
  if (!key || key.includes('YOUR_')) {
    $('#keyNotice').hidden = false;
    return;
  }

  const script = document.createElement('script');
  script.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(key)}&libraries=services&autoload=false`;
  script.onload = () => kakao.maps.load(() => {
    state.map = new kakao.maps.Map($('#map'), {
      center: new kakao.maps.LatLng(36.3504, 127.3845),
      level: 7
    });
    state.geocoder = new kakao.maps.services.Geocoder();
    state.places = new kakao.maps.services.Places();
    state.storeMarker = new kakao.maps.Marker();
    state.currentMarker = new kakao.maps.Marker({
      title: '현재 위치',
      zIndex: 5,
      image: currentLocationImage()
    });
    state.infoWindow = new kakao.maps.InfoWindow({ zIndex: 3 });
  });
  script.onerror = () => {
    setStatus('카카오맵을 불러오지 못했습니다. 키와 등록 도메인을 확인하세요.');
  };
  document.head.appendChild(script);
}

function closeStoreDetails() {
  state.selectionRequest += 1;
  $('#storeDetail').hidden = true;
  if (state.storeMarker) {
    state.storeMarker.setMap(null);
  }
  if (state.infoWindow) {
    state.infoWindow.close();
  }
}

function search() {
  closeStoreDetails();

  const terms = $('#q').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const district = $('#district').value;
  state.visibleStores = state.stores
    .filter(store => (!district || store.a.includes(district))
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
      </button>
    `).join('')
    : '<p class="empty-results">검색 결과가 없습니다.</p>';
  setStatus(`전체 ${state.stores.length.toLocaleString()}개 중 조건에 맞는 결과를 표시합니다.`);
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

function showVerifiedStoreLocation(store, point, result, requestId) {
  if (requestId !== state.selectionRequest) {
    return;
  }

  state.map.relayout();
  state.storeMarker.setPosition(point);
  state.storeMarker.setMap(state.map);
  state.map.setLevel(3);

  const resolvedAddress = result.road_address?.address_name
    || result.address?.address_name
    || store.a;
  state.infoWindow.setContent(`
    <div class="map-info">
      <strong>${escapeHtml(store.n)}</strong>
      <br><small>${escapeHtml(resolvedAddress)}</small>
      <br><small>${escapeHtml(store.c)}</small>
    </div>
  `);
  state.infoWindow.open(state.map, state.storeMarker);
  state.map.setCenter(point);
  setStatus('가맹점 주소와 일치하는 위치를 지도에 표시했습니다.');
  loadPlaceDetails(store, point, requestId);
}

function showStore(index) {
  const store = state.visibleStores[index];
  if (!store) {
    return;
  }

  const requestId = ++state.selectionRequest;
  state.locationRequest += 1;
  if (state.currentMarker) {
    state.currentMarker.setMap(null);
  }

  $('#storeDetail').hidden = false;
  $('#detailName').textContent = store.n;
  $('#detailAddress').textContent = store.a;
  $('#detailCategory').textContent = store.c;
  $('#detailPhone').textContent = '조회 중...';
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

  state.storeMarker.setMap(null);
  state.infoWindow.close();
  setStatus(`“${store.n}” 주소를 확인하는 중입니다.`);

  state.geocoder.addressSearch(geocodingQuery(store.a), (results, status) => {
    if (requestId !== state.selectionRequest) {
      return;
    }

    const result = status === kakao.maps.services.Status.OK
      ? results.find(candidate => addressMatchesStore(store.a, candidate))
      : null;
    const point = result && coordinateFromAddressResult(result);
    if (!point) {
      setStatus('주소와 일치하는 좌표를 확인하지 못했습니다. 잘못된 위치는 표시하지 않았습니다.');
      $('#detailPhone').textContent = '제공 정보 없음';
      return;
    }

    setStatus(`“${store.n}” 좌표를 주소와 대조하는 중입니다.`);
    state.geocoder.coord2Address(point.getLng(), point.getLat(), (addressResults, addressStatus) => {
      if (requestId !== state.selectionRequest) {
        return;
      }

      const verifiedAddress = addressStatus === kakao.maps.services.Status.OK
        ? addressResults.find(candidate => addressMatchesStore(store.a, candidate))
        : null;
      if (!verifiedAddress) {
        const reverseAddress = addressStatus === kakao.maps.services.Status.OK
          ? addressResults
            .flatMap(candidate => [
              candidate.road_address && candidate.road_address.address_name,
              candidate.address && candidate.address.address_name
            ])
            .find(Boolean)
          : '';
        const addressNotice = reverseAddress ? ` Kakao 역주소: ${reverseAddress}.` : '';
        setStatus(`좌표를 가맹점 주소와 대조하지 못했습니다.${addressNotice} 잘못된 위치는 표시하지 않았습니다.`);
        $('#detailPhone').textContent = '제공 정보 없음';
        return;
      }

      showVerifiedStoreLocation(store, point, result, requestId);
    });
  }, { analyze_type: 'similar' });
}

function locationErrorMessage(error) {
  if (error.code === 1) {
    return '위치 권한이 거부되었습니다. 브라우저 설정에서 위치 권한을 허용한 뒤 다시 시도해 주세요.';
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
  if (!state.map || !state.currentMarker) {
    setStatus('카카오 지도가 아직 준비되지 않았습니다. 잠시 후 다시 시도해 주세요.');
    return;
  }

  closeStoreDetails();
  const requestId = ++state.locationRequest;
  state.currentMarker.setMap(null);
  setStatus('현재 위치를 확인하는 중입니다.');

  navigator.geolocation.getCurrentPosition(position => {
    if (requestId !== state.locationRequest) {
      return;
    }

    const latitude = Number(position.coords.latitude);
    const longitude = Number(position.coords.longitude);
    if (!isValidCoordinate(latitude, longitude)) {
      setStatus('브라우저에서 유효한 위도와 경도를 받지 못했습니다.');
      return;
    }

    const point = new kakao.maps.LatLng(latitude, longitude);
    state.map.relayout();
    state.currentMarker.setPosition(point);
    state.currentMarker.setMap(state.map);
    state.map.setLevel(4);
    state.map.setCenter(point);
    setStatus('현재 위치를 별도 마커로 표시했습니다.');
  }, error => {
    if (requestId === state.locationRequest) {
      state.currentMarker.setMap(null);
      setStatus(locationErrorMessage(error));
    }
  }, {
    enableHighAccuracy: true,
    timeout: 15000,
    maximumAge: 0
  });
}

$('#go').addEventListener('click', search);
$('#q').addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    search();
  }
});
$('#district').addEventListener('change', search);
$('#results').addEventListener('click', event => {
  const button = event.target.closest('[data-i]');
  if (button) {
    showStore(Number(button.dataset.i));
  }
});
$('#closeDetail').addEventListener('click', closeStoreDetails);
$('#locate').addEventListener('click', locateCurrentPosition);

boot();
