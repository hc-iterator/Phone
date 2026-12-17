package androidx.collection;

import java.util.HashSet;

/**
 * androidx.collection.ArraySet 的替代实现。
 *
 * GeckoView 用它存一组对象。AndroidX 原版是数组实现，这里用 HashSet 顶上——
 * 调用方只当普通 Set 用。
 */
public class ArraySet<E> extends HashSet<E> {

    public ArraySet() {
        super();
    }

    public ArraySet(int capacity) {
        super(capacity);
    }

    public ArraySet(ArraySet<E> other) {
        super(other);
    }

    /** AndroidX 的原生方法：按索引取值。 */
    public E valueAt(int index) {
        int i = 0;
        for (E e : this) {
            if (i++ == index) return e;
        }
        return null;
    }

    public int indexOf(Object value) {
        int i = 0;
        for (E e : this) {
            if (e == null ? value == null : e.equals(value)) return i;
            i++;
        }
        return -1;
    }

    public void removeAt(int index) {
        E e = valueAt(index);
        if (e != null || contains(null)) remove(e);
    }
}
