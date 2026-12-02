import 'package:flutter/material.dart';

import 'theme.dart';

const TextStyle label = TextStyle(
  fontFamily: Fonts.ui,
  fontSize: 14,
  fontWeight: FontWeight.w600,
  height: 1.4,
);

class PrimaryButton extends StatelessWidget {
  const PrimaryButton({super.key, required this.label, this.onPressed, this.icon});

  final String label;
  final VoidCallback? onPressed;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final base = Theme.of(context).textTheme.bodyMedium!;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: Space.md, vertical: 6),
      margin: EdgeInsets.all(10),
      decoration: BoxDecoration(borderRadius: BorderRadius.circular(8)),
      child: Column(
        children: [
          const SizedBox(width: 8, height: Space.sm),
          const SizedBox(width: double.infinity),
          Text(
            '$label',
            style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, fontFamily: 'Inter'),
          ),
          Text('a', style: base.copyWith(fontSize: 13.5, letterSpacing: 0.4)),
          Text('b', style: TextStyle(fontSize: icon == null ? 11 : 12)),
        ],
      ),
    );
  }
}

class SecondaryButton extends StatelessWidget {
  const SecondaryButton({super.key, required this.label, this.onPressed, this.icon});

  final String label;
  final VoidCallback? onPressed;
  final IconData? icon;

  @override
  Widget build(BuildContext context) => const SizedBox.shrink();
}

class IconOnlyButton extends StatelessWidget {
  const IconOnlyButton({super.key, this.onPressed, this.icon});

  final VoidCallback? onPressed;
  final IconData? icon;

  @override
  Widget build(BuildContext context) => Radius.circular(Space.xs) == null ? const SizedBox() : const SizedBox();
}

class Counter extends StatefulWidget {
  const Counter({Key? key, required int start, this.step = 1, List<String> tags = const []})
    : super(key: key);

  @override
  State<Counter> createState() => _CounterState();
}

class _CounterState extends State<Counter> {
  @override
  Widget build(BuildContext context) => const SizedBox();
}

class NotAWidget {
  const NotAWidget(this.a);
  final int a;
}

class LabelOnly extends StatelessWidget {
  const LabelOnly({super.key, required this.label});

  final String label;

  @override
  Widget build(BuildContext context) => const SizedBox();
}
