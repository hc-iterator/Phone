package androidx.collection;

/**
 * androidx.collection.ArrayMap 的替代实现。
 *
 * AndroidX 里 ArrayMap 继承自 SimpleArrayMap，这里保持同样关系，
 * 这样 GeckoView 里两种类型互相赋值都不会出错。
 */
public class ArrayMap<K, V> extends SimpleArrayMap<K, V> {

    public ArrayMap() {
        super();
    }

    public ArrayMap(int capacity) {
        super(capacity);
    }

    public ArrayMap(ArrayMap<K, V> other) {
        super(other);
    }
}
