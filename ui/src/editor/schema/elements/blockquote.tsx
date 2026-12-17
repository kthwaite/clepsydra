import type { CreateProps, ElementDescriptor } from "../descriptor";
import type { BlockquoteElement } from "../types";

export const blockquoteDescriptor: ElementDescriptor<BlockquoteElement> = {
  type: "blockquote",
  kind: "block",
  create: ({
    children = [{ text: "" }],
    ...rest
  }: CreateProps<BlockquoteElement>) => ({
    type: "blockquote",
    children,
    ...rest,
  }),
  render: ({ attributes, children, element }) => (
    <blockquote
      {...attributes}
      data-block-id={element.blockId}
      className="my-5 border-l-2 border-keyline pl-4 text-[18px] leading-[1.5] text-ink-2"
    >
      {children}
    </blockquote>
  ),
  toMdast: (node, ctx) => ({
    type: "blockquote",
    children: ctx.blockChildren(node.children),
  }),
};

export const makeBlockquote = blockquoteDescriptor.create;
