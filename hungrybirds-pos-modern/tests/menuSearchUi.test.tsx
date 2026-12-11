import { Children, isValidElement } from 'react';
import type { FocusEvent, MouseEvent, ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MenuGrid } from '../src/components/MenuGrid';
import { MenuSearchBar } from '../src/components/MenuSearchBar';

const NOOP = () => {};

function findElement(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
): ReactElement<Record<string, unknown>> | null {
  if (!isValidElement<Record<string, unknown>>(node)) return null;
  if (predicate(node)) return node;
  for (const child of Children.toArray(node.props.children as ReactNode)) {
    const match = findElement(child, predicate);
    if (match) return match;
  }
  return null;
}

describe('MenuSearchBar enlarged sizing and click-to-select-all', () => {
  it('renders enlarged search bar dimensions and clear button inside MenuGrid and MenuSearchBar', () => {
    const gridHtml = renderToStaticMarkup(<MenuGrid onPick={NOOP} />);
    expect(gridHtml).toContain('id="posMenuSearchInput"');
    expect(gridHtml).toContain('h-12');
    expect(gridHtml).toContain('text-base');
    expect(gridHtml).toContain('pl-12 pr-12');
    expect(gridHtml).toContain('rounded-xl');

    const withQueryHtml = renderToStaticMarkup(
      <MenuSearchBar value="zinger burger" onChange={NOOP} />,
    );
    expect(withQueryHtml).toContain('aria-label="Clear menu search"');
    expect(withQueryHtml).toContain('w-9 h-9');
    expect(withQueryHtml).toContain('w-5 h-5');
  });

  it('selects all text on click and focus when non-empty, skips empty values, and clears on Clear click', () => {
    const onChange = vi.fn();
    const tree = MenuSearchBar({ value: 'zinger burger', onChange });

    const inputEl = findElement(tree, (el) => el.type === 'input' && el.props.id === 'posMenuSearchInput');
    expect(inputEl).not.toBeNull();

    const selectFn = vi.fn();
    const setSelectionRangeFn = vi.fn();
    const fakeInput = {
      value: 'zinger burger',
      select: selectFn,
      setSelectionRange: setSelectionRangeFn,
    } as unknown as HTMLInputElement;

    const onClick = inputEl!.props.onClick as (e: MouseEvent<HTMLInputElement>) => void;
    const onFocus = inputEl!.props.onFocus as (e: FocusEvent<HTMLInputElement>) => void;

    onClick({ currentTarget: fakeInput } as MouseEvent<HTMLInputElement>);
    expect(selectFn).toHaveBeenCalledTimes(1);
    expect(setSelectionRangeFn).toHaveBeenCalledWith(0, 13);

    onFocus({ currentTarget: fakeInput } as FocusEvent<HTMLInputElement>);
    expect(selectFn).toHaveBeenCalledTimes(2);
    expect(setSelectionRangeFn).toHaveBeenNthCalledWith(2, 0, 13);

    const emptySelectFn = vi.fn();
    const emptyInput = { value: '', select: emptySelectFn } as unknown as HTMLInputElement;
    onClick({ currentTarget: emptyInput } as MouseEvent<HTMLInputElement>);
    expect(emptySelectFn).not.toHaveBeenCalled();

    const clearBtn = findElement(
      tree,
      (el) => el.type === 'button' && el.props['aria-label'] === 'Clear menu search',
    );
    expect(clearBtn).not.toBeNull();
    (clearBtn!.props.onClick as () => void)();
    expect(onChange).toHaveBeenCalledWith('');
  });
});
