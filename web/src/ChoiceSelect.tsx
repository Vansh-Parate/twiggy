import * as Select from "@radix-ui/react-select";
import { Check, ChevronDown } from "lucide-react";

export function ChoiceSelect({ label, value, options, onChange, invalid }: {
  label: string; value: string; options: { value: string; label: string }[];
  onChange: (value: string) => void; invalid?: boolean;
}) {
  return <div className="choice-field">
    <span className="choice-label">{label}</span>
    <Select.Root value={value} onValueChange={onChange}>
      <Select.Trigger className="choice-trigger" aria-label={label} aria-invalid={invalid || undefined}>
        <Select.Value /><Select.Icon><ChevronDown size={16} aria-hidden="true" /></Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content className="choice-menu" position="popper" sideOffset={5} collisionPadding={10}>
          <Select.Viewport className="choice-viewport">
            {options.map((option) => <Select.Item className="choice-item" value={option.value} key={option.value}>
              <Select.ItemText>{option.label}</Select.ItemText>
              <Select.ItemIndicator><Check size={15} aria-hidden="true" /></Select.ItemIndicator>
            </Select.Item>)}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  </div>;
}
