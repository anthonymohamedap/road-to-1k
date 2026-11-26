(function(){
  "use strict";

  var databaseName = "road-to-1000-offline";

  function openDatabase(){
    return new Promise(function(resolve, reject){
      if (!window.indexedDB){
        reject(new Error("This browser does not support offline storage."));
        return;
      }
      var request = window.indexedDB.open(databaseName, 1);
      var blocked = false;
      request.onupgradeneeded = function(){
        var db = request.result;
        db.createObjectStore("sets", { keyPath: "seq", autoIncrement: true }).createIndex("uid", "uid");
        db.createObjectStore("profiles");
        db.createObjectStore("metadata");
      };
      request.onblocked = function(){
        blocked = true;
        reject(new Error("Offline storage is blocked by another tab. Close it and reload."));
      };
      request.onerror = function(){
        reject(request.error);
      };
      request.onsuccess = function(){
        var db = request.result;
        if (blocked){ db.close(); return; }
        db.onversionchange = function(){ db.close(); };
        resolve(db);
      };
    });
  }

  function transaction(db, name, mode, work){
    return new Promise(function(resolve, reject){
      var tx = mode === "readwrite"
        ? db.transaction(name, mode, { durability: "strict" })
        : db.transaction(name, mode);
      var value;
      tx.oncomplete = function(){ resolve(value); };
      tx.onabort = function(){ reject(tx.error || new Error("Offline storage was interrupted.")); };
      work(tx.objectStore(name), function(result){ value = result; });
    });
  }

  function randomWriterId(){
    if (window.crypto.randomUUID) return window.crypto.randomUUID();
    var bytes = window.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    var id = Array.from(bytes, function(byte){ return byte.toString(16).padStart(2, "0"); }).join("");
    return id.slice(0, 8) + "-" + id.slice(8, 12) + "-" + id.slice(12, 16) + "-" + id.slice(16, 20) + "-" + id.slice(20);
  }

  // Tabs share one writer ID and counter so they can replay the same queue safely.
  function getWriterId(db){
    var candidate = randomWriterId();
    return transaction(db, "metadata", "readwrite", function(store, done){
      var request = store.get("writerId");
      request.onsuccess = function(){
        if (request.result){
          done(request.result);
        } else {
          store.add(candidate, "writerId");
          done(candidate);
        }
      };
    });
  }

  function checkAccount(uid){
    if (typeof uid !== "string" || !uid) throw new Error("Offline storage needs an account ID.");
  }

  async function open(){
    var db = await openDatabase();
    var writerId;
    try {
      writerId = await getWriterId(db);
    } catch (error) {
      db.close();
      throw error;
    }

    return {
      writerId: writerId,
      async append(uid, change){
        checkAccount(uid);
        var record = { uid: uid, day: change.day, reps: change.reps, loggedAt: change.loggedAt };
        return transaction(db, "sets", "readwrite", function(store, done){
          var request = store.add(record);
          request.onsuccess = function(){
            record.seq = request.result;
            done(record);
          };
        });
      },
      async list(uid){
        checkAccount(uid);
        return transaction(db, "sets", "readonly", function(store, done){
          var request = store.index("uid").getAll(uid);
          request.onsuccess = function(){
            done(request.result.sort(function(a, b){ return a.seq - b.seq; }));
          };
        });
      },
      async remove(uid, seq){
        checkAccount(uid);
        return transaction(db, "sets", "readwrite", function(store, done){
          var request = store.get(seq);
          request.onsuccess = function(){
            var owned = !!request.result && request.result.uid === uid;
            if (owned) store.delete(seq);
            done(owned);
          };
        });
      },
      async loadProfile(uid){
        checkAccount(uid);
        return transaction(db, "profiles", "readonly", function(store, done){
          var request = store.get(uid);
          request.onsuccess = function(){ done(request.result || null); };
        });
      },
      async saveProfile(uid, profile){
        checkAccount(uid);
        return transaction(db, "profiles", "readwrite", function(store){
          var request = store.get(uid);
          request.onsuccess = function(){
            var current = request.result;
            var savedSequence = current && current.setSync && current.setSync[writerId];
            var nextSequence = profile.setSync && profile.setSync[writerId];
            if ((savedSequence || 0) <= (nextSequence || 0)) store.put(profile, uid);
          };
        });
      }
    };
  }

  window.TrackerOutbox = { open: open };
})();
