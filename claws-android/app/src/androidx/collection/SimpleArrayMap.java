package androidx.collection;

import java.util.HashMap;
import java.util.Map;

/**
 * androidx.collection.SimpleArrayMap 的替代实现。
 *
 * GeckoView 的 GeckoBundle 用它存键值对。这里用 HashMap 顶上：
 * GeckoView 只把它当 Map 用，不依赖"底层是数组"的内部实现。
 */
public class SimpleArrayMap<K, V> extends HashMap<K, V> {

    public SimpleArrayMap() {
        super();
    }

    public SimpleArrayMap(int capacity) {
        super(capacity);
    }

    public SimpleArrayMap(SimpleArrayMap<K, V> other) {
        super(other);
    }

    /** 按索引取键——AndroidX 的原生方法，万一被调用也给出合理结果。 */
    public K keyAt(int index) {
        int i = 0;
        for (K k : keySet()) {
            if (i++ == index) return k;
        }
        return null;
    }

    public V valueAt(int index) {
        int i = 0;
        for (V v : values()) {
            if (i++ == index) return v;
        }
        return null;
    }

    public int indexOfKey(Object key) {
        int i = 0;
        for (K k : keySet()) {
            if (k == null ? key == null : k.equals(key)) return i;
            i++;
        }
        return -1;
    }

    public int indexOfValue(Object value) {
        int i = 0;
        for (V v : values()) {
            if (v == null ? value == null : v.equals(value)) return i;
            i++;
        }
        return -1;
    }

    public void removeAt(int index) {
        K k = keyAt(index);
        if (k != null || containsKey(null)) remove(k);
    }

    public void setValueAt(int index, V value) {
        K k = keyAt(index);
        if (k != null || containsKey(null)) put(k, value);
    }

    public V getOrDefault(Object key, V defaultValue) {
        V v = get(key);
        return (v != null || containsKey(key)) ? v : defaultValue;
    }

    public V putIfAbsent(K key, V value) {
        V v = get(key);
        if (v == null) v = put(key, value);
        return v;
    }

    /** AndroidX 版本有这个方法，GeckoBundle 可能用来做快照。 */
    @SuppressWarnings("unchecked")
    public void putAll(Map<? extends K, ? extends V> map) {
        super.putAll(map);
    }
}
